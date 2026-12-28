// The Connectors list's sections, apart from React so a test can pin each rule: what is Connected (it has worked, and the
// channel the team talks to the agent on), what is Not connected (a connect left unfinished, a first login that failed, and
// the tools offered to connect), each row's one status and what an Admin can do about it, and what of both needs a person.
import type { CatalogEntry } from '../../../shared/catalog'
import type { SlackTeammate, ToolsData } from '../../agent/types'
import type { ToolState } from '../../state/derive'
import { STATE, lostOf } from './page/states'
import type { State } from './page/states'
import { LOGIN_BY_US } from '../../../shared/support-contact'
import { SLACK_NOT_SET_UP } from '../../../shared/contract/error-codes'
import { SLACK_KEY } from '../../shell/tool-route'
import { failedWhy, noticeOf } from './page/view'
import type { Who } from './page/view'
import type { ToolConnectionDetail } from '../../../shared/contract/tools'
import { askAdmins } from '../../lib/admins'

/** What a Not connected row's button does: open the connect dialog at it, sign in at a built-in tool, or start a catalog entry. */
export type Does = 'resume' | 'signin' | 'catalog'

export type ConnectedRow =
  | { kind: 'tool'; key: string; name: string; working: boolean }
  | { kind: 'mcp'; key: string; name: string; working: boolean }
  | { kind: 'channel'; key: string; name: string; working: boolean }

export interface NotConnectedRow {
  kind: 'tool' | 'mcp' | 'catalog' | 'listed'
  key: string
  name: string
  /** What it's for. */
  desc: string
  /** The one status. Null on a tool only offered to connect. */
  status: string | null
  /** Why it didn't connect, in one plain line. Null when there's nothing to say. */
  reason: string | null
  /** The row's one button, or null (a Member's, or nothing to do from here). */
  action: { label: string; does: Does } | null
  /** An Admin can delete the unfinished entry (route 171). */
  remove: boolean
  /** Offered to connect, not started: listed after every unfinished entry. */
  offered: boolean
}

/** The words on a connection by address still being set up, by who is looking. Null once it has worked (it's Connected). */
export function unfinishedOf(who: Who, state: State, lastError?: ToolConnectionDetail['lastError']): Pick<NotConnectedRow, 'status' | 'reason' | 'action' | 'remove'> | null {
  const s = STATE[state]
  if (s.worked) return null
  // A try the hub recorded as failed says so, with its reason; a review that waits stays a review (its reason shows beside it).
  const reason = failedWhy({ lastError })
  const failed = reason !== null && !s.review
  if (who === 'member') return { status: failed ? "Didn't connect" : 'Waiting on an admin', reason, action: null, remove: false }
  return s.review
    ? { status: 'Needs review', reason, action: { label: 'Review tools', does: 'resume' }, remove: true }
    : { status: failed ? "Didn't connect" : 'Finish connecting', reason, action: { label: failed ? 'Try again' : 'Continue', does: 'resume' }, remove: true }
}

export interface ListInput {
  who: Who
  /** The connect dialog exists here (the product, an Admin): a catalog entry's Connect goes there. */
  byAddress: boolean
  tools: Pick<ToolsData, 'connected' | 'beingConnected' | 'catalog' | 'channels' | 'details' | 'connectionsUnreadable'>
  /** Inhouse in Slack, once read: set up, Slack has its row whether or not a Slack connection exists. */
  slack: SlackTeammate | null
  /** A built-in tool's state and its list line, as its page says them (`toolView`). */
  view: (key: string) => { state: ToolState; listLine: string }
  /** Whether a built-in tool can be signed in from here (the agent's `signsInBuiltIns`). */
  signsInBuiltIns: boolean
  /** When a built-in tool's first login failed, in words ("at 5:41 AM" today, else "on Nov 14"), or null. */
  failedAt: (key: string) => string | null
  /** The one-click catalog a brand is offered (`listedCatalog()`). */
  listed: readonly CatalogEntry[]
  /** The tools read has answered: until it has, which entries already have a connection isn't known, so none is offered
   *  (each would read Connect for a moment, a tool already connected among them). */
  read: boolean
  /** The search: whether a name and its line match. */
  hit: (name: string, desc: string) => boolean
  /** A channel the stage hasn't reached ("Included from Act"): listed, but not working. */
  locked: (need: number) => boolean
}

/** The channel row's own words: the same app as a tool (Slack workspace), used for something else. Still searched. */
export const CHANNEL_LINE = 'Gets notices from your agent'

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })

/**
 * Every tool, channel and offer in exactly one section. Connected: what works now first, then what needs a look (paused,
 * a login or key lost), by name within each. Not connected: the unfinished entries by name, then what's offered, by name.
 */
export function toolsList(input: ListInput): { connected: ConnectedRow[]; notConnected: NotConnectedRow[] } {
  const { who, tools } = input
  const admin = who === 'admin'
  const connected: ConnectedRow[] = []
  const notConnected: NotConnectedRow[] = []
  const nameOf = (k: string) => tools.details[k]?.name ?? k
  const descOf = (k: string) => tools.details[k]?.desc ?? ''
  const seen = new Set<string>()

  // A built-in tool in `connected` stays there while a reconnect is in progress (it is in `beingConnected` too).
  for (const k of tools.connected) {
    seen.add(k)
    if (input.hit(nameOf(k), descOf(k))) connected.push({ kind: 'tool', key: k, name: nameOf(k), working: input.view(k).state === 'connected' })
  }
  for (const k of tools.beingConnected) {
    if (seen.has(k)) continue
    seen.add(k)
    if (input.hit(nameOf(k), descOf(k))) notConnected.push({ kind: 'tool', key: k, name: nameOf(k), desc: descOf(k), status: input.view(k).listLine, reason: null, action: null, remove: false, offered: false })
  }
  for (const c of tools.catalog) {
    if (seen.has(c.k)) continue
    // Seen before the search, so a search can't swap in the listed entry by the same key (Connect by address) for it.
    seen.add(c.k)
    if (!input.hit(c.name, c.desc)) continue
    const failed = input.failedAt(c.k)
    const label = failed !== null ? 'Try again' : 'Connect'
    notConnected.push({
      kind: 'catalog', key: c.k, name: c.name, desc: c.desc,
      status: failed !== null ? "Didn't connect" : null,
      reason: failed !== null ? `Its login failed ${failed}.${input.signsInBuiltIns ? '' : ` ${LOGIN_BY_US}`}` : null,
      action: admin && c.accountId !== undefined && input.signsInBuiltIns ? { label, does: 'signin' } : null,
      remove: false, offered: failed === null,
    })
  }
  const teammate = input.slack !== null && input.slack.state !== SLACK_NOT_SET_UP ? input.slack : null
  if (teammate !== null && input.hit('Slack', CHANNEL_LINE)) connected.push({ kind: 'channel', key: SLACK_KEY, name: 'Slack', working: teammate.state === 'on' && teammate.working })
  for (const c of tools.channels) {
    // One Slack row: Inhouse in Slack is it when it's set up.
    if (teammate !== null && c.key === SLACK_KEY) continue
    if (input.hit(c.name, CHANNEL_LINE)) connected.push({ kind: 'channel', key: c.key, name: c.name, working: !input.locked(c.need) })
  }
  const logos = new Set<string>()
  for (const [k, d] of Object.entries(tools.details)) {
    const conn = d.connection
    if (conn === undefined) continue
    if (conn.logo !== undefined) logos.add(conn.logo)
    if (!input.hit(d.name, d.desc)) continue
    const unfinished = unfinishedOf(who, conn.state, conn.lastError)
    if (unfinished === null) connected.push({ kind: 'mcp', key: k, name: d.name, working: conn.state === 'live' && d.paused !== true })
    else notConnected.push({ kind: 'mcp', key: k, name: d.name, desc: d.desc, offered: false, ...unfinished })
  }
  // A catalog entry with a connection of its own (any state), or a built-in tool by the same key, is that row; the rest are offered.
  // Nor while the connections by address couldn't be read: the list then holds the built-in tools only.
  for (const e of input.read && tools.connectionsUnreadable !== true ? input.listed : []) {
    if (logos.has(e.key) || seen.has(e.key) || !input.hit(e.name, e.line)) continue
    notConnected.push({ kind: 'listed', key: e.key, name: e.name, desc: e.line, status: null, reason: null, action: admin && input.byAddress ? { label: 'Connect', does: 'catalog' } : null, remove: false, offered: true })
  }

  connected.sort((a, b) => Number(b.working) - Number(a.working) || byName(a, b))
  notConnected.sort((a, b) => Number(a.offered) - Number(b.offered) || byName(a, b))
  return { connected, notConnected }
}

/** What a card under Needs you asks: a Not connected row's own button, or, for one that worked, what its page asks. */
export interface NeedsRow {
  kind: 'tool' | 'mcp' | 'catalog'
  key: string
  name: string
  /** What happened, in one line, and for a Member who to ask. */
  line: string
  action: { label: string; does: Does | 'permissions' | 'reconnect' } | null
  remove: boolean
  /** It has worked, so it is one of the connected ones too. */
  connected: boolean
}

export interface NeedsInput {
  who: Who
  details: ToolsData['details']
  /** The active Admins' first names, so a Member is told who to ask. */
  admins: readonly string[]
  view: ListInput['view']
  signsInBuiltIns: boolean
}

/**
 * The list with what waits for a person lifted out of its sections: what stopped working first, then a connect left
 * unfinished, then a check or a choice, by name within each. What it says and offers is the tool's own page's notice
 * (`noticeOf`), so the two never disagree. One that only isn't answering stays where it is, and so does a paused one,
 * whatever else is wrong with it: nobody has to do anything.
 */
export function needsYou({ connected, notConnected }: { connected: readonly ConnectedRow[]; notConnected: readonly NotConnectedRow[] }, input: NeedsInput): { needs: NeedsRow[]; connected: ConnectedRow[]; notConnected: NotConnectedRow[] } {
  const { who } = input
  const found: { rank: number; row: NeedsRow }[] = []
  const working: ConnectedRow[] = []
  for (const r of connected) {
    if (input.details[r.key]?.paused === true) { working.push(r); continue }
    if (r.kind === 'tool' && input.view(r.key).state === 'disconnected') {
      const theirs = who === 'admin' ? (input.signsInBuiltIns ? null : LOGIN_BY_US) : askAdmins(input.admins)
      found.push({ rank: 0, row: { kind: 'tool', key: r.key, name: r.name, line: [`${r.name}'s sign-in ended`, theirs].filter(x => x !== null).join('. '), action: who === 'admin' && input.signsInBuiltIns ? { label: 'Reconnect', does: 'reconnect' } : null, remove: false, connected: true } })
      continue
    }
    const c = r.kind === 'mcp' ? input.details[r.key]?.connection : undefined
    const notice = c === undefined ? null : noticeOf(who, c, r.name, input.admins)
    if (c === undefined || notice === null || (notice.ask === 'none' && notice.who === null)) { working.push(r); continue }
    found.push({
      rank: lostOf(c.state) !== null ? 0 : 2,
      row: {
        kind: 'mcp', key: r.key, name: r.name, line: notice.who === null ? notice.title : `${notice.title}. ${notice.who}`,
        action: notice.action === null ? null : { label: notice.action, does: notice.ask === 'permissions' ? 'permissions' : 'resume' }, remove: false, connected: true,
      },
    })
  }
  const offered: NotConnectedRow[] = []
  for (const r of notConnected) {
    // A built-in tool Inhouse is connecting waits for us, not for them.
    if (r.offered || r.kind === 'tool' || r.kind === 'listed') { offered.push(r); continue }
    found.push({ rank: 1, row: { kind: r.kind, key: r.key, name: r.name, line: r.reason === null ? r.status ?? '' : `${r.status}. ${r.reason}`, action: r.action, remove: r.remove, connected: false } })
  }
  found.sort((a, b) => a.rank - b.rank || byName(a.row, b.row))
  return { needs: found.map(f => f.row), connected: working, notConnected: offered }
}
