// What a tool connected by address shows its people: status by the name and one notice.
// The pure rules, apart from React so a test can pin each: who is looking, what the status says, which one notice shows and what it
// asks of the person. Every line is ours, from the hub's state word; nothing the tool says.
import type { ToolConnectionDetail } from '../../../../shared/contract/tools'
import type { ConnectionDetail, ConnectionToolsAnswer } from '../../../../shared/contract/connections'
import { catalogEntryFor } from '../../../../shared/catalog'
import { connectReasonText } from '../../../../shared/connect-reasons'
import { askAdmins } from '../../../lib/admins'
import { STATE, isLeftOut } from './states'

/**
 * Where a personal connection's files go: the Library is the team's, so a file the agent saves from someone's own tool is
 * the team's to see. Said when "Only me" is picked and on that tool's page.
 */
export const LIBRARY_NOTE = 'Files your Inhouse agent saves from this tool are in Library, where your team can see them.'

/** Who is looking: an Admin connects and reviews, a Member reads. */
export type Who = 'admin' | 'member'

/** A tool page's two tabs, Shopify's and a connected tool's alike. */
export type ToolTab = 'overview' | 'permissions'
export const TOOL_TABS: readonly (readonly [ToolTab, string])[] = [['overview', 'Overview'], ['permissions', 'Permissions']]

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

/** The sign-in line's end when a server refused a call for want of a scope: the next sign-in asks for it. */
export const STEP_UP_WORDS = 'Sign in again to allow this'

/** The tag by the name. */
export function statusOf(who: Who, c: Pick<ToolConnectionDetail, 'state' | 'lastError' | 'leftOut'>, paused: boolean): string {
  const s = STATE[c.state]
  if (s.lost === 'login') return 'Sign in again'
  if (s.lost === 'key') return 'Needs a new key'
  if (s.lost === 'down') return 'Unavailable'
  if (isLeftOut(c)) return 'Too many tools'
  if (s.worked) return paused ? 'Access paused' : 'Connected'
  if (s.review) return who === 'admin' ? 'Needs review' : 'Being connected'
  return c.lastError !== undefined ? "Didn't connect" : 'Being connected'
}

/** The line under a paused tool's header: only the one who may resume it is told to, anyone else who does. */
export function pausedText(who: Who, name: string): string {
  return who === 'admin' ? `Access is paused. Resume it and you can ask about ${name} again.` : 'Access is paused. An admin can resume it.'
}

/**
 * Remove's confirm: what it does (it signs out only where the tool holds a login or a key), then what else it touches.
 * No routine or skill records which connected tool it uses, so the second line says how any of them behaves after.
 */
export function removeWords(name: string, signsOut: boolean): { text: string; also: string } {
  return {
    text: `${signsOut ? `Inhouse signs out of ${name} and deletes it here.` : `Inhouse deletes ${name} here.`} Your Inhouse agent can't use it after that. You can add it again from Tools.`,
    also: `Routines and skills that use it run without ${name}, and its changes waiting for approval are withdrawn.`,
  }
}

/** The toast once a tool is removed. `revoked: false`: it held a login the tool didn't let go of. */
export function removedText(name: string, revoked: boolean): string {
  return revoked ? `${name} is removed.` : `${name} is removed, but its access wasn't removed on its side. Remove the app there too.`
}

/** What a notice asks of the person. `admin` opens the Admin's connect dialog; `permissions` the page's Permissions tab. */
export type Ask = 'admin' | 'permissions' | 'none'

export interface Notice {
  /** The icon, from the app's set. */
  icon: string
  title: string
  text: string
  /** What the person does about it: the words on the button, or a plain line when it isn't theirs to do. */
  ask: Ask
  /** The button's words (for `admin`). */
  action: string | null
  /** When it isn't theirs: who does, in a plain line. */
  who: string | null
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many)

/**
 * The one notice the page shows, or null when all is well (a connected tool says nothing). Words: what stopped, what it means for
 * the agent, what to do; no dates the page doesn't hold. `admins`: the active Admins' first names, so a Member is told who to ask.
 */
export function noticeOf(who: Who, c: Pick<ToolConnectionDetail, 'state' | 'changed' | 'leftOut'>, name: string, admins: readonly string[] = []): Notice | null {
  const askFor = (action: string): Pick<Notice, 'ask' | 'action' | 'who'> =>
    who === 'admin' ? { ask: 'admin', action, who: null } : { ask: 'none', action: null, who: askAdmins(admins) }
  const lost = STATE[c.state].lost
  if (lost === 'login') return { icon: 'link_off', title: `${name}'s sign-in ended`, text: `Your Inhouse agent can't read ${name} until someone signs in again. It picks up where it left off.`, ...askFor('Sign in again') }
  if (lost === 'key') return { icon: 'shield_lock', title: `${name} stopped accepting the saved key`, text: `Your Inhouse agent can't read ${name} until there's a new key. Add one from ${name}'s settings and it picks up where it left off.`, ...askFor('Add a new key') }
  if (lost === 'down') return { icon: 'hourglass_empty', title: `${name} isn't answering`, text: `Your Inhouse agent can't use ${name} until its tools can be read again. We try again each time the agent needs it.`, ask: 'none', action: null, who: null }
  // Blocking a tool takes it out of the list the agent is offered, so fewer tools fit the check again. The notice goes
  // once a list fits (the server clears the mark).
  if (isLeftOut(c)) {
    return {
      icon: 'tune',
      title: `Your Inhouse agent isn't using ${name}'s tools`,
      text: `${name} offers more tools than Inhouse can check at once, so all of them are left out for now. Block the ones you don't need in Permissions and your agent can use the rest.`,
      ...(who === 'admin' ? { ask: 'permissions' as const, action: 'Choose tools', who: null } : { ask: 'none' as const, action: null, who: askAdmins(admins) }),
    }
  }
  if (c.state === 'live' && c.changed > 0) {
    const n = c.changed
    return {
      icon: 'block',
      title: `${n === 1 ? 'One tool is' : `${n} tools are`} waiting for a check`,
      text: `Your Inhouse agent won't use ${plural(n, 'it', 'them')} until Inhouse reads ${name}'s tools again. That happens on its own, or an admin can review ${plural(n, 'it', 'them')} now. Everything else works as before.`,
      ...(who === 'admin' ? { ask: 'admin' as const, action: 'Review the change', who: null } : { ask: 'none' as const, action: null, who: askAdmins(admins, 'review it') }),
    }
  }
  return null
}

/**
 * What the page says while the connection is being set up. Null when a notice speaks instead. `slim`: an Admin's connect
 * left before its sign-in, said in one line with a way to sign in, not a card. `first`: its tools are read and none was
 * ever confirmed, so finishing takes the defaults; a re-review (or a list not read yet) promises no levels.
 */
export function settingUp(who: Who, c: Pick<ToolConnectionDetail, 'state' | 'lastError'>, name: string, first: boolean): { title: string; text: string; slim?: true } | null {
  const s = STATE[c.state]
  const why = failedWhy(c)
  if (s.review) {
    return who === 'admin'
      ? { title: `${name} is signed in`, text: `Your Inhouse agent reads nothing until you finish connecting.${first ? ' Its reads are then allowed, and its changes ask first.' : ''}` }
      : { title: 'An admin finishes connecting it next', text: `${name} is signed in. Your Inhouse agent reads nothing until an admin finishes connecting it.` }
  }
  if (s.first && why !== null) {
    return { title: `${name} didn't connect`, text: who === 'admin' ? `${why} Continue connecting to try again.` : `${why} An admin can try again.` }
  }
  if (s.first && who === 'admin' && s.waits === 'signin') return { title: 'Sign-in not finished.', text: `${name} connects as soon as someone signs in.`, slim: true }
  if (s.first) {
    return who === 'admin'
      ? { title: `Finish connecting ${name}`, text: 'It waits for its API key.' }
      : { title: 'An admin is setting this up', text: "It shows here as connected when it's ready. There's nothing for you to do." }
  }
  return null
}

/**
 * The tool page's one approvals row, in words. An Admin lets members use the changes of any tools connected by address
 * (`t:mcp_member_approve`, a set); a Member reads where it stands. Either way each tool's level still decides: Always
 * allow runs the change, Needs approval shows its card.
 */
export function membersApproveWords(name: string, on: boolean, mayChange: boolean): { title: string; text: string } {
  if (mayChange) {
    // The mark covers every change in this tool, not one kind of change.
    if (on) return { title: 'Members can use changes', text: `A member's change in ${name} works as yours does: Always allow runs it, Needs approval shows them its card.` }
    return { title: 'Members can use changes', text: `Off: an admin approves every change a member asks for in ${name}. Turn it on when members who aren't admins work in ${name} too.` }
  }
  return on
    ? { title: 'You can use changes', text: `Your changes in ${name} work as an admin set each tool: Always allow runs them, Needs approval shows you the card first.` }
    : { title: 'An admin approves changes', text: `Each change in ${name} waits for an admin's approval.` }
}

/**
 * Whether the agent may send what it read in other tools to this one (route 164). The egress guard refuses such a call
 * to a tool that isn't trusted and tells the person to mark it here, so both states are said, to an Admin and a Member alike.
 */
export function trustWords(name: string, trusted: boolean): { title: string; text: string } {
  return trusted
    ? { title: 'Trusted', text: `Your Inhouse agent may send what it reads in your other tools, such as a customer's email or an order number, to ${name}. Its scripts can read from ${name} too.` }
    : { title: 'Not trusted', text: `Your Inhouse agent won't send what it reads in your other tools to ${name}, and its scripts can't read from ${name}. It still uses what ${name} gives it.` }
}

/**
 * The connect's offer to trust a tool made to receive store data (catalog `receivesStoreData`): it starts ticked, so it
 * says why, and what ticking it lets the agent do, as the tool page's Confirm does.
 */
export function trustOfferWords(name: string): { label: string; text: string } {
  return {
    label: `Trust ${name} with your other tools' data`,
    text: `${name} is made to receive your store's data, so this starts ticked. Your Inhouse agent may then send what it reads in your other tools, such as customers' emails and order numbers, to ${name}.`,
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

/** When a sign-in began, in a sentence after "Signed in at <host>": "today at 9:41 AM", "on Dec 2 at 9:41 AM". */
export const signedInWhen = (day: string, time: string): string => `${day === 'today' ? 'today' : `on ${day}`} at ${time}`

/** What a finished check says: no baseline, no change, or how many tools changed. */
export const checkedWords = (changed: number | null): string =>
  changed === null ? 'Checked just now.' : changed === 0 ? 'Checked just now. No changes.' : `Checked just now. ${changed === 1 ? 'One tool' : `${changed} tools`} changed.`

/** Said for an app the hub holds without its ID (one saved before the hub kept IDs). */
export const APP_ID_UNSHOWN = "Its ID isn't shown here."

/**
 * The App row of a sign-in connection's Overview: the ID of the app registered by hand it signs in with, `unshown` for an
 * app saved before the hub kept its ID, null for none. The hub says which client the sign-in used. One saved before it
 * did is inferred: a login server with no registration signs in only through an app registered by hand, or our ID page
 * where the catalog says it signs in through that alone; so one of those that has signed in, with no ID held, holds an app
 * whose ID isn't known, and Replace app is still the way to change it.
 */
export function appRowOf(c: Pick<ConnectionDetail, 'transport' | 'path' | 'destinations' | 'clientId' | 'clientSource'>, signedIn: boolean): { clientId: string } | 'unshown' | null {
  if (c.transport !== 'https' || c.path !== 'signin') return null
  if (c.clientId !== undefined) return { clientId: c.clientId }
  if (c.clientSource !== undefined) return c.clientSource === 'app' ? 'unshown' : null
  if (!signedIn || c.destinations === null || c.destinations.registration !== null) return null
  return catalogEntryFor(c.destinations.mcp)?.client === 'cimd' ? null : 'unshown'
}
