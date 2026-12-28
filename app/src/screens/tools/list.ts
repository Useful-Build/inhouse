// The Connectors list, apart from React so a test can pin each rule: what is connected (it has worked, and the channel the
// team talks to the agent on), what isn't (a connect left unfinished, a first login that failed, the tools offered to
// connect), what of both needs a person and what settles it, and which section each card is in.
import type { CatalogEntry } from '../../../shared/catalog'
import { OTHER_CATEGORY, TOOL_CATEGORIES, CATEGORY_TITLE } from '../../../shared/tool-category'
import type { ToolCategory } from '../../../shared/tool-category'
import type { SlackTeammate, ToolsData } from '../../agent/types'
import type { ToolState } from '../../state/derive'
import { CONNECT_REASON_TEXT } from '../../../shared/connect-reasons'
import { isReview, lostOf } from './page/states'
import { SLACK_NOT_SET_UP } from '../../../shared/contract/error-codes'
import { SLACK_KEY } from '../../shell/tool-route'
import { failedWhy, noticeOf, settingUp } from './page/view'
import type { Who } from './page/view'
import type { ToolConnectionDetail } from '../../../shared/contract/tools'

/**
 * What a card's button does: open the connect dialog at it, open its Permissions, sign in at a built-in tool (for the first
 * time, or again), or start a catalog entry.
 */
export type Does = 'resume' | 'permissions' | 'signin' | 'reconnect' | 'catalog'
export interface CardAction { label: string; does: Does }

interface Row {
  key: string
  name: string
  category: ToolCategory
}

export interface ConnectedRow extends Row {
  kind: 'tool' | 'mcp' | 'channel'
  working: boolean
}

/** What needs a person: one line on what happened and the button that settles it, as its page's notice has it in full. */
export interface NeedsRow extends Row {
  kind: 'tool' | 'mcp' | 'catalog'
  line: string
  /** Null for a Member, and for a sign-in only Inhouse support can fix. */
  action: CardAction | null
  /** It has worked, so it is one of the connected ones too. */
  connected: boolean
}

/** One not connected, with nothing for anyone to finish: offered, or being set up by Inhouse support. */
export interface OfferedRow extends Row {
  kind: 'tool' | 'catalog' | 'listed'
  /** What it's for. */
  desc: string
  /** An Admin connects it from here. */
  action: CardAction | null
  /** At the end of its card, when there's nothing to press: "On request" or "Live by Nov 20". */
  note: string | null
  /**
   * Why there's nothing to press here: Inhouse support is setting it up (`live`), only they can (`us`), or an Admin does
   * it (`admin`). Null when this person can connect it.
   */
  waits: 'live' | 'us' | 'admin' | null
}

export interface ListInput {
  who: Who
  /** The connect dialog exists here (the product, an Admin): a catalog entry's Connect goes there. */
  byAddress: boolean
  tools: Pick<ToolsData, 'connected' | 'beingConnected' | 'catalog' | 'channels' | 'details' | 'connectionsUnreadable'>
  /** Inhouse in Slack, once read: set up, Slack has its row whether or not a Slack connection exists. */
  slack: SlackTeammate | null
  /** A built-in tool's state, as its page has it (`toolView`). */
  stateOf: (key: string) => ToolState
  /** When a tool being set up goes live, in words ("Live by Nov 20"). */
  liveBy: (key: string) => string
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
const ON_REQUEST = 'On request'
const BY_SUPPORT = 'Inhouse support can fix it.'

/** What needs a person, in a card's few words. */
type Issue = Pick<NeedsRow, 'line' | 'action'>

const act = (who: Who, label: string, does: Does): CardAction | null => who === 'admin' ? { label, does } : null

/**
 * What a connection by address asks of a person, or null when it asks nothing: it works, someone paused it, or it only
 * isn't answering. Whether it asks, and what settles it, is the page's own rule (`noticeOf`, `settingUp`); only the words
 * are a card's, so the two never disagree.
 */
export function issueOf(who: Who, c: Pick<ToolConnectionDetail, 'state' | 'changed' | 'leftOut' | 'lastError'>, name: string, paused: boolean): (Issue & { rank: number }) | null {
  // As an Admin's page has it: a Member's says the same and names who to ask.
  const setup = settingUp('admin', c, name, false)
  if (setup !== null) {
    const why = failedWhy(c)
    // Signed in: what's left is an Admin's look, whatever the last try ended on.
    if (isReview(c.state)) return { rank: 1, line: ['Signed in, but not finished', why].filter(Boolean).join('. '), action: act(who, 'Finish', 'resume') }
    if (why !== null) return { rank: 1, line: `Didn't connect. ${why === CONNECT_REASON_TEXT.signin_refused ? 'The sign-in was refused.' : why}`, action: act(who, setup.action!, 'resume') }
    return { rank: 1, line: setup.ask === 'signin' ? "The sign-in isn't finished" : 'It waits for its API key', action: act(who, setup.action!, 'resume') }
  }
  const notice = noticeOf('admin', c, name, [], { paused })
  if (paused || notice === null || notice.ask === 'none') return null
  const lost = lostOf(c.state)
  if (lost !== null) return { rank: 0, line: lost === 'login' ? 'Its sign-in ended' : 'Its saved key was refused', action: act(who, notice.action!, 'resume') }
  return notice.ask === 'permissions'
    ? { rank: 2, line: 'Not in use. Too many actions to check.', action: act(who, 'Choose', 'permissions') }
    : { rank: 2, line: c.changed === 1 ? 'One action changed and needs a look' : `${c.changed} actions changed and need a look`, action: act(who, 'Review', 'resume') }
}

export interface ToolList { needs: NeedsRow[]; connected: ConnectedRow[]; offered: OfferedRow[] }

/**
 * Every tool, channel and offer, each once. What needs a person: what stopped working first, then a connect left
 * unfinished, then a check or a choice. Connected and offered keep the order they come in, the offered ones by what can
 * be done: being set up, one press away, then on request.
 */
export function toolsList(input: ListInput): ToolList {
  const { who, tools } = input
  const admin = who === 'admin'
  const needs: { rank: number; row: NeedsRow }[] = []
  const connected: ConnectedRow[] = []
  const offered: OfferedRow[] = []
  const nameOf = (k: string) => tools.details[k]?.name ?? k
  const descOf = (k: string) => tools.details[k]?.desc ?? ''
  const categoryOf = (k: string) => tools.details[k]?.category ?? OTHER_CATEGORY
  const seen = new Set<string>()

  // A built-in tool in `connected` stays there while a reconnect is in progress (it is in `beingConnected` too).
  for (const k of tools.connected) {
    seen.add(k)
    if (!input.hit(nameOf(k), descOf(k))) continue
    const row = { key: k, name: nameOf(k), category: categoryOf(k) }
    const state = input.stateOf(k)
    if (state !== 'disconnected' || tools.details[k]?.paused === true) { connected.push({ kind: 'tool', ...row, working: state === 'connected' }); continue }
    needs.push({ rank: 0, row: { kind: 'tool', ...row, line: input.signsInBuiltIns ? 'Its sign-in ended' : `Its sign-in ended. ${BY_SUPPORT}`, action: input.signsInBuiltIns ? act(who, 'Sign in again', 'reconnect') : null, connected: true } })
  }
  for (const k of tools.beingConnected) {
    if (seen.has(k)) continue
    seen.add(k)
    if (input.hit(nameOf(k), descOf(k))) offered.push({ kind: 'tool', key: k, name: nameOf(k), category: categoryOf(k), desc: descOf(k), action: null, note: input.liveBy(k), waits: 'live' })
  }
  for (const c of tools.catalog) {
    if (seen.has(c.k)) continue
    // Seen before the search, so a search can't swap in the listed entry by the same key (Connect by address) for it.
    seen.add(c.k)
    if (!input.hit(c.name, c.desc)) continue
    const row = { kind: 'catalog' as const, key: c.k, name: c.name, category: c.category ?? OTHER_CATEGORY }
    const failed = input.failedAt(c.k)
    const here = c.accountId !== undefined && input.signsInBuiltIns
    if (failed !== null) needs.push({ rank: 1, row: { ...row, line: `Didn't connect. Its sign-in failed ${failed}.${input.signsInBuiltIns ? '' : ` ${BY_SUPPORT}`}`, action: here ? act(who, 'Try again', 'signin') : null, connected: false } })
    else offered.push({ ...row, desc: c.desc, action: here ? act(who, 'Connect', 'signin') : null, note: here ? null : ON_REQUEST, waits: !here ? 'us' : admin ? null : 'admin' })
  }
  const teammate = input.slack !== null && input.slack.state !== SLACK_NOT_SET_UP ? input.slack : null
  if (teammate !== null && input.hit('Slack', CHANNEL_LINE)) connected.push({ kind: 'channel', key: SLACK_KEY, name: 'Slack', category: OTHER_CATEGORY, working: teammate.state === 'on' && teammate.working })
  for (const c of tools.channels) {
    // One Slack row: Inhouse in Slack is it when it's set up.
    if (teammate !== null && c.key === SLACK_KEY) continue
    if (input.hit(c.name, CHANNEL_LINE)) connected.push({ kind: 'channel', key: c.key, name: c.name, category: OTHER_CATEGORY, working: !input.locked(c.need) })
  }
  const logos = new Set<string>()
  for (const [k, d] of Object.entries(tools.details)) {
    const conn = d.connection
    if (conn === undefined) continue
    if (conn.logo !== undefined) logos.add(conn.logo)
    if (!input.hit(d.name, d.desc)) continue
    const row = { kind: 'mcp' as const, key: k, name: d.name, category: categoryOf(k) }
    const issue = issueOf(who, conn, d.name, d.paused === true)
    if (issue === null) connected.push({ ...row, working: conn.state === 'live' && d.paused !== true })
    else needs.push({ rank: issue.rank, row: { ...row, line: issue.line, action: issue.action, connected: issue.rank !== 1 } })
  }
  // A catalog entry with a connection of its own (any state), or a built-in tool by the same key, is that row; the rest are offered.
  // Nor while the connections by address couldn't be read: the list then holds the built-in tools only.
  for (const e of input.read && tools.connectionsUnreadable !== true ? input.listed : []) {
    if (logos.has(e.key) || seen.has(e.key) || !input.hit(e.name, e.line)) continue
    offered.push({ kind: 'listed', key: e.key, name: e.name, category: e.category, desc: e.line, action: input.byAddress ? act(who, 'Connect', 'catalog') : null, note: null, waits: admin && input.byAddress ? null : 'admin' })
  }

  const turn = (r: OfferedRow) => r.waits === 'live' ? 0 : r.waits === 'us' ? 2 : 1
  return {
    needs: needs.sort((a, b) => a.rank - b.rank).map(n => n.row),
    connected,
    offered: offered.sort((a, b) => turn(a) - turn(b)),
  }
}

export type View = 'all' | 'connected'
export type CategoryPick = 'all' | ToolCategory
export type Card = { at: 'needs'; row: NeedsRow } | { at: 'connected'; row: ConnectedRow } | { at: 'offered'; row: OfferedRow }

const cardsIn = (list: ToolList, view: View): Card[] => {
  const needs = list.needs.map((row): Card => ({ at: 'needs', row }))
  const on = (c: Card) => c.at === 'needs' && c.row.connected
  const connected = [...needs.filter(on), ...list.connected.map((row): Card => ({ at: 'connected', row }))]
  // Connected ones first, wherever they end up.
  return view === 'connected' ? connected : [...connected, ...needs.filter(c => !on(c)), ...list.offered.map((row): Card => ({ at: 'offered', row }))]
}

/** How many cards a view holds, in one category or in all. */
export const countOf = (list: ToolList, view: View, category: CategoryPick): number =>
  cardsIn(list, view).filter(c => category === 'all' || c.row.category === category).length

/** A section this long shows its first few and a way to the rest. */
const FOLD_OVER = 6
const FOLD_TO = 4

export interface Section {
  title: string
  /** How many it holds, folded ones included. */
  count: number
  cards: Card[]
  /** Long enough to fold: whether it's open now. Null when it never folds. */
  open: boolean | null
}

/**
 * The page's sections: with every category, what needs a person first, then one per category (one for what works, in the
 * Connected view); with one category picked, only that. A search or a picked category never hides part of its answer.
 */
export function sectionsOf(list: ToolList, now: { who: Who; view: View; category: CategoryPick; searching: boolean; opened: readonly string[] }): Section[] {
  const cards = cardsIn(list, now.view)
  const flat = now.category === 'all'
  const groups: [string, Card[]][] = []
  const rest = flat ? cards.filter(c => c.at !== 'needs') : cards
  // In the order they're ranked, not connected ones first.
  if (flat) groups.push([now.who === 'admin' ? 'Needs you' : 'Need an admin', list.needs.filter(r => now.view === 'all' || r.connected).map(row => ({ at: 'needs', row }))])
  if (flat && now.view === 'connected') groups.push(['Working', rest])
  else for (const c of TOOL_CATEGORIES) if (flat || c === now.category) groups.push([CATEGORY_TITLE[c], rest.filter(x => x.row.category === c)])
  return groups.filter(([, cs]) => cs.length > 0).map(([title, cs]) => {
    const folds = flat && !now.searching && cs.length > FOLD_OVER
    const open = now.opened.includes(title)
    return { title, count: cs.length, cards: folds && !open ? cs.slice(0, FOLD_TO) : cs, open: folds ? open : null }
  })
}
