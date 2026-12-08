// Connecting a catalog tool from a chat's connect card: the card's one click, on the same connect routes the connect
// page uses, from the browser (the click is the Admin's). Nothing here runs before that click: the agent's proposal
// fetched nothing, and the hub checks the address (public, no redirects) only now, in detect.
//
// The click signs in where the card said, or nowhere: detect's login server must be the catalog entry's, and the page the
// browser leaves for must be on that host. A connection already set up under the entry's name is used only when it is
// the entry's own endpoint. Its tools start as the hub's defaults (reads on, changes off, sends ask each time), and
// the connection starts untrusted, as every catalog connection does.
import type { ConnectionDetail, ConnectionsClient } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { NOT_FOUND } from '../../../../shared/contract/error-codes'
import { catalogEntry } from '../../../../shared/catalog'
import type { CatalogEntry } from '../../../../shared/catalog'
import type { ConnectProposal } from '../../../../shared/contract/questions'
import { defaultTools, firstConnect, foundOf, hostOf, idOfSlug, nameOfHost, settingsFor, signInHost, slugOfName, stepOfState } from './flow'

/** Where a catalog connect stands after one step. */
export type CatalogStep =
  /** Leave for this sign-in page (its host is the entry's own login host). */
  | { signIn: string; connection: ConnectionDetail }
  /** Connected: `tools` is how many it lists to the agent. */
  | { connected: ConnectionDetail; tools: number }
  /** It can't go on from the card: why, and whether the tool's page or the connect page is where to carry on. */
  | { stop: 'elsewhere' | 'notLive' | 'unfinished' | 'reviewFirst' | 'moved'; open: 'tool' | 'connect'; connection: ConnectionDetail | null }

/** The host of the entry's own login page, as its catalog entry names it. */
export const entryLoginHost = (e: CatalogEntry): string => hostOf(e.signIn.authorize)

const sameHref = (a: string, b: string): boolean => {
  try { return new URL(a).href === new URL(b).href } catch { return false }
}

/** The connection by id, or null when there is none. */
async function readOrNull(connections: ConnectionsClient, id: string): Promise<ConnectionDetail | null> {
  try { return await connections.read(id) } catch (e) { if (e instanceof AgentError && e.code === NOT_FOUND) return null; throw e }
}

/**
 * The card's Connect for a catalog entry: the entry's connection (set up now if there is none), then the next step.
 * `leave` false (the card reading where a sign-in left off) never starts a sign-in: an unfinished one stops there.
 */
export async function connectCatalog(connections: ConnectionsClient, e: CatalogEntry, o: { leave: boolean }): Promise<CatalogStep> {
  const id = idOfSlug(slugOfName(e.name))
  let c = await readOrNull(connections, id)
  if (c !== null && (c.transport !== 'https' || c.destinations === null || !sameHref(c.destinations.mcp, e.endpoint))) return { stop: 'elsewhere', open: 'tool', connection: c }
  if (c === null) {
    if (!o.leave) return { stop: 'unfinished', open: 'connect', connection: null }
    const d = await connections.detect(e.endpoint)
    const kind = foundOf(d)
    if (kind !== 'signin' && kind !== 'open') return { stop: 'moved', open: 'connect', connection: null }
    if (kind === 'signin' && signInHost(d.destinations) !== entryLoginHost(e)) return { stop: 'moved', open: 'connect', connection: null }
    c = await connections.prepare({
      slug: slugOfName(e.name), name: e.name, about: '',
      binding: { transport: 'https', path: kind === 'open' ? 'none' : 'signin', destinations: d.destinations, settings: settingsFor(d.destinations.mcp) },
    })
  }
  return next(connections, e, c, o)
}

async function next(connections: ConnectionsClient, e: CatalogEntry, c: ConnectionDetail, o: { leave: boolean }): Promise<CatalogStep> {
  const step = stepOfState(c.state)
  if (step === 'signin') {
    if (!o.leave || c.path !== 'signin') return { stop: 'unfinished', open: 'connect', connection: c }
    const s = await connections.startSignIn(c.id)
    const named = c.destinations !== null ? signInHost(c.destinations) : null
    let ok = false
    try { const u = new URL(s.authorizeUrl); ok = u.protocol === 'https:' && u.host === s.host && s.host === named && named === entryLoginHost(e) } catch { /* not an address */ }
    return ok ? { signIn: s.authorizeUrl, connection: c } : { stop: 'moved', open: 'tool', connection: c }
  }
  const t = await connections.tools(c.id)
  if (step === 'connected') return { connected: c, tools: t.tools.filter(x => x.hidden === null && x.mode !== 'new').length }
  // A review after connect (a tool changed or was added) is an Admin's own, tool by tool: never the defaults.
  if (!firstConnect(t.tools)) return { stop: 'reviewFirst', open: 'connect', connection: c }
  const sent = defaultTools(t.tools)
  await connections.confirmTools(c.id, { generation: t.generation, ifRev: t.rev, defaults: sent })
  const now = await connections.read(c.id)
  return now.state === 'live' ? { connected: now, tools: sent.length } : { stop: 'notLive', open: 'tool', connection: now }
}

/** What the card says when it can't go on. */
export const STOP_TEXT: Record<Extract<CatalogStep, { stop: unknown }>['stop'], (name: string) => string> = {
  elsewhere: name => `A tool named ${name} is already set up another way. Open it from Tools.`,
  notLive: () => "The tools were saved, but the connection isn't live yet. Open it from Tools in a moment.",
  unfinished: () => "The sign-in didn't finish. Press Connect to sign in again.",
  reviewFirst: name => `Some of ${name}'s tools need a review first. Review them on its connect page.`,
  moved: name => `${name} can't be connected in one click right now. Connect it from Tools.`,
}

/** The card's name for the tool: the catalog's, else one made from the host (the host itself when none can be). */
export const proposalName = (p: ConnectProposal): string =>
  p.kind === 'catalog' ? (catalogEntry(p.catalogKey)?.name ?? p.catalogKey) : (nameOfHost(p.host) || p.host)

/** The card's line once connected: "Connected. 12 tools, reads on." */
export const connectedSummary = (tools: number): string => `Connected. ${tools} ${tools === 1 ? 'tool' : 'tools'}, reads on.`
