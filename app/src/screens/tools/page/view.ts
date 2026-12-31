// What a connector's page shows its people: its status and one notice.
// The pure rules, apart from React so a test can pin each: who is looking, what the status says, which one notice shows and what it
// asks of the person. Every line is ours, from the hub's state word; nothing the tool says.
import type { ToolConnectionDetail } from '../../../../shared/contract/tools'
import type { ConnectionCheckChanges, ConnectionDetail, ConnectionToolsAnswer } from '../../../../shared/contract/connections'
import { catalogEntryFor } from '../../../../shared/catalog'
import { CONNECT_REASON_TEXT, connectReasonText } from '../../../../shared/connect-reasons'
import { askAdmins } from '../../../lib/admins'
import { STATE, isLeftOut } from './states'

/**
 * What a personal connection doesn't keep private: the Library is the team's, so a file the agent saves from it is the
 * team's to see, and every Admin sees the approval cards for changes asked on it. Said when "Just me" is picked and on
 * that tool's page.
 */
export const PERSONAL_NOTE = 'Files Inhouse saves from it go to Library, where your team can see them. Admins can see the changes Inhouse asks to make in it.'

/** Who is looking: an Admin connects and reviews, a Member reads. */
export type Who = 'admin' | 'member'

/** A connector page's two tabs. */
export type ToolTab = 'overview' | 'permissions'

/** The person from what the server says they may do (`can`), not from a role's name (the Tools page's own rule). */
export function whoIs(can: { editTechnical: boolean } | null | undefined): Who {
  return can?.editTechnical === true ? 'admin' : 'member'
}

export type { State } from './states'
export { isConnected, isLeftOut, isReview, lostOf, needsAttention } from './states'

/**
 * Why the hub's last try failed, in one sentence of ours: the reason's sentence from the connect list, or a plain line for a
 * failure with no reason of its own. Null when no failure is recorded.
 */
export function failedWhy(c: Pick<ToolConnectionDetail, 'lastError'>): string | null {
  if (c.lastError === undefined) return null
  return c.lastError === 'other' ? 'The last try stopped before it finished.' : connectReasonText(c.lastError)
}

/** A sign-in the tool's side refused. (Compared by its sentence: the icon check reads a quoted reason word as an icon name.) */
const REFUSED = CONNECT_REASON_TEXT.signin_refused

/** The status, on the page's Connection rows and in the list. A pause speaks first, as its notice does. */
export function statusOf(who: Who, c: Pick<ToolConnectionDetail, 'state' | 'lastError' | 'leftOut' | 'changed'>, paused: boolean): string {
  const s = STATE[c.state]
  if (s.worked && paused) return 'Paused'
  if (s.lost === 'login') return 'Sign-in ended'
  if (s.lost === 'key') return 'Needs a new key'
  if (s.lost === 'down') return 'Unavailable'
  if (isLeftOut(c) || (c.state === 'live' && c.changed > 0)) return 'Needs a look'
  if (s.worked) return 'Connected'
  if (s.review) return who === 'admin' ? 'Needs review' : 'Being connected'
  return c.lastError !== undefined ? "Didn't connect" : 'Being connected'
}

/**
 * Remove's confirm: what it does (it signs out only where the tool holds a login or a key), then what else it touches.
 * No routine or skill records which connected tool it uses, so the second part says how any of them behaves after.
 */
export function removeWords(name: string, signsOut: boolean): { text: string; also: string } {
  return {
    text: signsOut ? `Inhouse signs out of ${name} and deletes it here.` : `Inhouse deletes ${name} here.`,
    also: 'Changes waiting for approval are withdrawn, and routines and skills that use it run without it. You can connect it again any time.',
  }
}

/** The toast once a tool is removed. `revoked: false`: it held a login the tool didn't let go of. */
export function removedText(name: string, revoked: boolean): string {
  return revoked ? `${name} is removed.` : `${name} is removed, but its access wasn't removed on its side. Remove the app there too.`
}

/**
 * What a notice asks of the person: `admin` opens the Admin's connect dialog, `signin` starts the sign-in, `permissions`
 * opens the page's Permissions tab and `resume` ends a pause.
 */
export type Ask = 'admin' | 'signin' | 'permissions' | 'resume' | 'none'

export interface Notice {
  /** The icon, from the app's set. */
  icon: string
  title: string
  text: string
  /** What the person does about it: the words on the button, or a plain line when it isn't theirs to do. */
  ask: Ask
  /** The button's words. */
  action: string | null
  /** When it isn't theirs: who does, in a plain line. */
  who: string | null
}

/** The button for an Admin, or who to ask for a Member. */
const askFor = (who: Who, ask: Ask, action: string, admins: readonly string[]): Pick<Notice, 'ask' | 'action' | 'who'> =>
  who === 'admin' ? { ask, action, who: null } : { ask: 'none', action: null, who: askAdmins(admins) }

/** A connector someone paused. */
export const pausedNotice = (who: Who, name: string, admins: readonly string[] = []): Notice => ({
  icon: 'pause_circle', title: 'Access is paused', text: `Inhouse stopped reading ${name}. Checks and skills that use it leave it out.`, ...askFor(who, 'resume', 'Resume access', admins),
})
/** A sign-in that worked and ended. */
export const signInEnded = (who: Who, name: string, admins: readonly string[] = []): Notice => ({
  icon: 'link_off', title: `${name}'s sign-in ended`, text: `Inhouse can't read ${name} until someone signs in again. Then it picks up where it left off.`, ...askFor(who, 'admin', 'Sign in again', admins),
})

/**
 * The one notice a connected tool's page shows, or null when all is well (it says nothing then). Words: what stopped, what it
 * means, what to do. A pause speaks first, whatever else is wrong: Resume access is only here, and the hub neither checks
 * a paused connection again nor takes a new key for it. Once it's resumed, what else is wrong shows.
 * `admins`: the active Admins' first names, so a Member is told who to ask. `changedTitle`: the changed action's name,
 * when there's one and the page has read it.
 */
export function noticeOf(who: Who, c: Pick<ToolConnectionDetail, 'state' | 'changed' | 'leftOut'>, name: string, admins: readonly string[] = [], now: { paused?: boolean; changedTitle?: string | undefined } = {}): Notice | null {
  if (now.paused === true && STATE[c.state].worked) return pausedNotice(who, name, admins)
  const lost = STATE[c.state].lost
  if (lost === 'login') return signInEnded(who, name, admins)
  if (lost === 'key') return { icon: 'shield_lock', title: `${name} stopped accepting the saved key`, text: `Inhouse can't read ${name} until there's a new key. Add one from ${name}'s settings and it picks up where it left off.`, ...askFor(who, 'admin', 'Add a new key', admins) }
  if (lost === 'down') return { icon: 'hourglass_empty', title: `${name} isn't answering`, text: `Inhouse tries again each time it needs ${name}. There's nothing to do here.`, ask: 'none', action: null, who: null }
  // Blocking an action takes it out of the list the agent is offered, so fewer fit the check again. The notice goes once
  // the list fits (the server clears the mark).
  if (isLeftOut(c)) {
    return {
      icon: 'tune', title: `Inhouse isn't using ${name} yet`,
      text: "It offers more actions than Inhouse can check at once. Block the ones you don't need and it can use the rest.",
      ...askFor(who, 'permissions', 'Choose actions', admins),
    }
  }
  if (c.state === 'live' && c.changed > 0) {
    const one = c.changed === 1
    return {
      icon: 'error',
      title: !one ? `${c.changed} of ${name}'s actions changed` : now.changedTitle !== undefined ? `"${now.changedTitle}" changed` : `One of ${name}'s actions changed`,
      text: `Inhouse won't use ${one ? 'it' : 'them'} until an admin has looked. Everything else works as before.`,
      ...askFor(who, 'admin', 'See what changed', admins),
    }
  }
  return null
}

/**
 * What the page says while the connection is being set up, or null once it has worked. `first`: its tools are read and none
 * was ever confirmed, so finishing takes the defaults; a re-review (or a list not read yet) promises no levels.
 */
export function settingUp(who: Who, c: Pick<ToolConnectionDetail, 'state' | 'lastError'>, name: string, first: boolean, admins: readonly string[] = []): Notice | null {
  const s = STATE[c.state]
  const why = failedWhy(c)
  const icon = 'hourglass_empty'
  const nobody = { ask: 'none', action: null, who: null } as const
  if (s.review) {
    return who === 'admin'
      ? { icon, title: `${name} is signed in`, text: `Inhouse reads nothing until you finish connecting.${first ? ' Its reads are then allowed, and its changes ask first.' : ''}`, ...askFor(who, 'admin', 'Finish connecting', admins) }
      : { icon, title: 'An admin finishes connecting it next', text: `${name} is signed in. Inhouse reads nothing until an admin finishes connecting it.`, ...nobody }
  }
  if (!s.first) return null
  if (why !== null) {
    const refused = why === REFUSED
    const check = refused && who === 'admin' ? ' Check that your account there is allowed to connect apps, then try again.' : ''
    return { icon: 'error', title: `${name} isn't connected yet`, text: `${refused ? "The sign-in was refused, so Inhouse can't read it." : `${why} Inhouse can't read it until it connects.`}${check}`, ...askFor(who, 'admin', 'Try again', admins) }
  }
  if (who === 'member') return { icon, title: 'An admin is setting this up', text: "It shows here as connected when it's ready. There's nothing for you to do.", ...nobody }
  return s.waits === 'signin'
    ? { icon, title: "The sign-in isn't finished", text: `Sign in to ${name} and Inhouse can start reading it.`, ...askFor(who, 'signin', 'Continue', admins) }
    : { icon, title: `Finish connecting ${name}`, text: 'It waits for its API key.', ...askFor(who, 'admin', 'Continue', admins) }
}

/** The Access card's first row (AccessRow says On or Off itself). A member's change goes as an Admin's does once it's on; each action's level still decides. */
export function membersApproveWords(name: string, on: boolean, mayChange: boolean): { title: string; text: string } {
  const title = 'Members can use changes'
  if (!mayChange) return { title, text: on ? "Your changes work as an admin's do." : 'An admin approves every change you ask for.' }
  return {
    title,
    text: on
      ? "A member's change works as an admin's does: Always allow runs it, and Ask first shows them the approval."
      : `An admin approves every change a member asks for. Turn it on when members work in ${name} too.`,
  }
}

/**
 * Whether the agent may send what it read in other tools to this one (route 164). The egress guard refuses such a call
 * to a tool that isn't trusted and tells the person to mark it here, so both states are said, to an Admin and a Member alike.
 */
export function trustWords(name: string, trusted: boolean): { title: string; text: string } {
  return {
    title: 'Share data from your other tools',
    text: trusted
      ? `Inhouse may send what it reads elsewhere, such as a customer's email or an order number, to ${name}. Its scripts can read from it too.`
      : `Inhouse uses what ${name} gives it, but never sends it what it reads in your other tools. Its scripts can't read from it.`,
  }
}

/**
 * The connect's offer to share other tools' data with a tool made to receive store data (catalog `receivesStoreData`): it starts ticked, so it
 * says why, and what ticking it lets the agent do, as the tool page's Confirm does.
 */
export function trustOfferWords(name: string): { label: string; text: string } {
  return {
    label: 'Share data from your other tools',
    text: `${name} is made to receive your store's data, so this starts ticked. Inhouse may then send what it reads in your other tools, such as customers' emails and order numbers, to ${name}.`,
  }
}

/** Whether `a` was read after a change `b` hasn't seen (a newer generation, or the same one at a later revision). */
export const laterThan = (a: Pick<ConnectionToolsAnswer, 'generation' | 'rev'>, b: Pick<ConnectionToolsAnswer, 'generation' | 'rev'>): boolean =>
  a.generation > b.generation || (a.generation === b.generation && a.rev > b.rev)

/**
 * How many tools a check changed: tools listed before and not now, now and not before, or listed both times with another
 * definition. A tool that left the list (`gone`) counts as not listed.
 */
export function toolsChanged(before: readonly Pick<ConnectionToolsAnswer['tools'][number], 'name' | 'defHash' | 'hidden'>[], after: typeof before): number {
  const listed = (ts: typeof before) => new Map(ts.filter(t => t.hidden !== 'gone').map(t => [t.name, t.defHash]))
  const a = listed(before)
  const b = listed(after)
  let n = 0
  for (const [name, hash] of a) if (b.get(name) !== hash) n++
  for (const name of b.keys()) if (!a.has(name)) n++
  return n
}

/** A moment in a Connection row, from its day ("today", "Dec 2") and time: "Today, 9:41 AM", "Dec 2, 9:41 AM". */
export const whenOf = (day: string, time: string): string => `${day.charAt(0).toUpperCase()}${day.slice(1)}, ${time}`

/** How many actions a check found new, changed or gone. */
export const foundIn = (c: ConnectionCheckChanges): number => c.added + c.updated + c.removed
/** What a finished check says: the hub's own counts, or from a hub that sends none, how many tools changed (null: nothing to compare with). */
export const checkedWords = (changed: number | null, by?: ConnectionCheckChanges): string =>
  by !== undefined && foundIn(by) > 0 ? `Just now. ${[by.added > 0 && `${by.added} new`, by.updated > 0 && `${by.updated} updated`, by.removed > 0 && `${by.removed} removed`].filter(Boolean).join(', ')}.`
    : changed === null ? 'Just now' : changed === 0 ? 'Just now. No changes.' : `Just now. ${changed} changed.`

/** Said for an app the hub holds without its ID (one saved before the hub kept IDs). */
export const APP_ID_UNSHOWN = "Its ID isn't shown here."

/**
 * The App ID row of a sign-in connection: the ID of the app registered by hand it signs in with, `unshown` for an
 * app saved before the hub kept its ID, null for none. The hub says which client the sign-in used. One saved before it
 * did is inferred: a login server with no registration signs in only through an app registered by hand, or our ID page
 * where the catalog says it signs in through that alone; so one of those that has signed in, with no ID held, holds an app
 * whose ID isn't known, and Replace is still the way to change it.
 */
export function appRowOf(c: Pick<ConnectionDetail, 'transport' | 'path' | 'destinations' | 'clientId' | 'clientSource'>, signedIn: boolean): { clientId: string } | 'unshown' | null {
  if (c.transport !== 'https' || c.path !== 'signin') return null
  if (c.clientId !== undefined) return { clientId: c.clientId }
  if (c.clientSource !== undefined) return c.clientSource === 'app' ? 'unshown' : null
  if (!signedIn || c.destinations === null || c.destinations.registration !== null) return null
  return catalogEntryFor(c.destinations.mcp)?.client === 'cimd' ? null : 'unshown'
}
