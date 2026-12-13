// Connecting a catalog tool from a chat's connect card: the card's one click, on the same connect routes the connect
// page uses, from the browser (the click is the Admin's). Nothing here runs before that click: the agent's proposal
// fetched nothing, and the hub checks the address (public, no redirects) only now, in detect.
//
// The click signs in where the card said, or nowhere: detect's login server must be the catalog entry's, and the page the
// browser leaves for must be on that host. A connection already set up under the entry's name is used only when it is
// the entry's own endpoint. Its tools start as the hub's defaults (read-only tools always allowed, the rest needing approval), and
// the connection starts untrusted, as every catalog connection does.
import type { ConnectionDetail, ConnectionTool, ConnectionsClient } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { NOT_FOUND } from '../../../../shared/contract/error-codes'
import { catalogEntry } from '../../../../shared/catalog'
import type { CatalogEntry } from '../../../../shared/catalog'
import type { ConnectProposal } from '../../../../shared/contract/questions'
import { countModes, defaultTools, firstConnect, foundOf, hostOf, idOfSlug, settingsFor, signInHost, slugOfName, stepOfState } from './flow'
import type { ModeCounts } from './flow'

/** Where a catalog connect stands after one step. */
export type CatalogStep =
  /** Leave for this sign-in page (its host is the entry's own login host). */
  | { signIn: string; connection: ConnectionDetail }
  /** Connected: what the hub applied to the tools it lists (read back, never what was sent). */
  | { connected: ConnectionDetail; counts: ModeCounts }
  /** It can't go on from the card: why, and whether the tool's page or the connect dialog is where to carry on. */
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
  if (step === 'connected') return { connected: c, counts: applied(t.tools) }
  // A review after connect (a tool changed or was added) is an Admin's own, tool by tool: never the defaults.
  if (!firstConnect(t.tools)) return { stop: 'reviewFirst', open: 'connect', connection: c }
  const sent = defaultTools(t.tools)
  await connections.confirmTools(c.id, { generation: t.generation, ifRev: t.rev, defaults: sent })
  const now = await connections.read(c.id)
  if (now.state !== 'live') return { stop: 'notLive', open: 'tool', connection: now }
  // The card says what the hub turned on, so the tools are read back rather than counted from what was sent.
  return { connected: now, counts: applied((await connections.tools(c.id, { stored: true, brief: true })).tools) }
}

/** Each listed tool's mode as the hub holds it (hidden and unreviewed tools aren't listed). */
const applied = (tools: readonly ConnectionTool[]): ModeCounts => countModes(tools.filter(x => x.hidden === null && x.mode !== 'new').map(x => x.mode))

/** What the card says when it can't go on. */
export const STOP_TEXT: Record<Extract<CatalogStep, { stop: unknown }>['stop'], (name: string) => string> = {
  elsewhere: name => `A tool named ${name} is already set up another way. Open it from Tools.`,
  notLive: () => "The tools were saved, but the connection isn't live yet. Open it from Tools in a moment.",
  unfinished: () => "The sign-in didn't finish. Press Connect to sign in again.",
  reviewFirst: name => `Some of ${name}'s tools need a review first. Review them in Tools.`,
  moved: name => `${name} can't be connected in one click right now. Connect it from Tools.`,
}

/** The card's name for the tool: the catalog's, else only where it is. A name made up from a host could pass for a tool it isn't. */
export const proposalName = (p: ConnectProposal): string =>
  p.kind === 'catalog' ? (catalogEntry(p.catalogKey)?.name ?? p.catalogKey) : `the tool at ${p.host}`

/**
 * The card's line once connected, from what the hub applied: "Connected. 12 tools, 8 reads on." Never "on" when none
 * are; a server that marks nothing read-only is still usable, each use asking first, so it never says to turn tools on.
 * `name`: the tool's, said in the line where the card doesn't already name it (an address card names only a host).
 */
export function connectedSummary(c: ModeCounts, name?: string): string {
  const n = c.read + c.write + c.ask + c.off
  const tools = `${n} ${n === 1 ? 'tool' : 'tools'}`
  const head = name === undefined ? 'Connected.' : `Connected ${name}.`
  if (c.read > 0) return `${head} ${tools}, ${c.read} ${c.read === 1 ? 'read' : 'reads'} on.`
  if (c.write + c.ask > 0) return `${head} ${tools}, each use needs approval.`
  return `${head} ${tools}, all blocked. Allow what you need on its Tools page.`
}
