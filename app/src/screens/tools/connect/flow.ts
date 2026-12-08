// Connecting a tool by address: the screen's pure rules, apart from React so a test can pin each.
// What a pasted address becomes, what a host names a tool, which step a connection's state is, and what the review sends.
import type { ConnectionDestinations, ConnectionDetail, ConnectionTool, DetectAnswer } from '../../../agent/types'
import { CONNECT_REASON_TEXT } from '../../../../shared/connect-reasons'
import { slugOfName } from '../../../../shared/catalog'
import { CONNECTION_NAME } from '../../../../shared/contract/connections'
export { KNOWN_SERVERS, settingsFor } from './known-servers'
export type { KnownServer } from './known-servers'

/**
 * Slugs no connection may take, as the shared contract's list: connect.test.ts keeps the two equal. `slack` stays: it is the
 * brand's own server in a script (`tools.slack` and its compiled post), so a connection slug `slack` would share its names.
 */
export const RESERVED_SLUGS: readonly string[] = ['shopify', 'slack', 'code', 'inhouse', 'member', 'index']

/** A connection's account id, `mcp:<slug>`. */
export const idOfSlug = (slug: string): string => `mcp:${slug}`
/** The slug in a connection's account id, or null for any other id. */
export const slugOfId = (id: string): string | null => /^mcp:([a-z][a-z0-9]{1,23})$/.exec(id)?.[1] ?? null

export type Address = { ok: true; url: string } | { ok: false; text: string }

/**
 * What the person pasted, as the exact https address detect takes (no user part or fragment; a query, the server's own
 * options, is kept as it was typed). A bare host gets `https://`; `http://` and a `#` are refused in words, never fixed
 * quietly. A site's root is its origin alone. A query naming a key or a token is the hub's to refuse, in its own words.
 */
export function parseAddress(raw: string): Address {
  const text = raw.trim()
  if (text === '') return { ok: false, text: "Paste the tool's address." }
  if (/^http:\/\//i.test(text)) return { ok: false, text: CONNECT_REASON_TEXT.address_not_https }
  let url: URL
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`) } catch { return { ok: false, text: "That doesn't look like an address." } }
  if (url.protocol !== 'https:') return { ok: false, text: CONNECT_REASON_TEXT.address_not_https }
  if (url.username !== '' || url.password !== '') return { ok: false, text: 'Leave the name and password out of the address.' }
  if (url.hash !== '') return { ok: false, text: 'Paste the address without anything after a #.' }
  // What detect's own address check takes (the contract's McpAddressSchema): a plain host, the path's and the query's usual characters.
  const out = url.origin + (url.pathname === '/' && url.search === '' ? '' : url.pathname) + url.search
  if (!/^https:\/\/[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?(?:\?[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*)?$/.test(out) || out.length > 2048) return { ok: false, text: "That doesn't look like an address." }
  return { ok: true, url: out }
}

/** The host of an address, or the address itself when it isn't one. */
export function hostOf(address: string): string {
  try { return new URL(address).host } catch { return address }
}

/** The address a person reads: host, path and query (part of the exact address), no scheme. */
export function shortAddress(address: string): string {
  try { const u = new URL(address); return u.host + (u.pathname === '/' && u.search === '' ? '' : u.pathname) + u.search } catch { return address }
}

/**
 * The address detect answered when it isn't the one asked: the server moved it on the same origin (a `/mcp` that wants
 * `/mcp/`), and the moved one is what the Admin confirms and calls go to. Null when they're the same address.
 */
export function movedTo(asked: string, mcp: string): string | null {
  try { return new URL(asked).href === new URL(mcp).href ? null : mcp } catch { return null }
}

type SignInAddresses = Pick<DetectAnswer['destinations'], 'metadata' | 'issuer' | 'authorize' | 'token' | 'registration' | 'revoke'>
const SIGNIN_PARTS: [keyof SignInAddresses, string][] = [['issuer', 'Login server'], ['authorize', 'Sign-in page'], ['token', 'Token address'], ['registration', 'Registration'], ['revoke', 'Sign-out address'], ['metadata', 'Details read from']]

/**
 * What changed in a sign-in's addresses, part by part, as a person reads them ("None" for one that's gone or new).
 * Compared as the hub compares them (record.ts `sameBinding`): each address in its normal form (a pathless one ends in
 * `/`), the metadata addresses in any order, so an address only spelled another way is no change.
 */
export function signInChanges(before: SignInAddresses, after: SignInAddresses): { label: string; was: string; now: string }[] {
  const read = (v: string | readonly string[] | null): string => (v === null ? 'None' : typeof v === 'string' ? shortAddress(v) : v.length === 0 ? 'None' : v.map(shortAddress).join(', '))
  const href = (a: string): string => { try { return new URL(a).href } catch { return a } }
  const key = (v: string | readonly string[] | null): string => JSON.stringify(v === null ? null : typeof v === 'string' ? href(v) : v.map(href).sort())
  return SIGNIN_PARTS.flatMap(([k, label]) => (key(before[k]) === key(after[k]) ? [] : [{ label, was: read(before[k]), now: read(after[k]) }]))
}

const SKIP_LABELS = new Set(['mcp', 'api', 'www', 'app', 'apps', 'server'])
/** A slug from a name: lower-case letters and digits, 24 at most (a name's own letters, never a guess). */
export { slugOfName }

/** The tool's name before anyone edits it: the host's first useful label, capitalised ("mcp.kestreldesk.com" gives "Kestreldesk"). */
export function nameOfHost(host: string): string {
  const labels = host.replace(/:\d+$/, '').toLowerCase().split('.').filter(l => l !== '')
  // Slack's own server is named so its slug isn't the reserved `slack` ("Slack workspace" gives `slackworkspace`).
  if (labels.length >= 2 && labels[labels.length - 2] === 'slack' && labels[labels.length - 1] === 'com') return 'Slack workspace'
  const body = labels.length > 2 ? labels.slice(0, -1) : labels.length === 2 ? [labels[0]!] : labels
  const label = body.find(l => !SKIP_LABELS.has(l)) ?? body[body.length - 1] ?? ''
  const words = label.replace(/[^a-z0-9]+/g, ' ').trim()
  return words === '' ? '' : words.charAt(0).toUpperCase() + words.slice(1)
}

const ABOUT = /^[\p{L}\p{N} .,&'():;!?/-]{0,160}$/u

/** Why a name can't be used, in words, or null. The slug comes from it, so it must leave at least a letter and a character. */
export function nameProblem(name: string): string | null {
  if (!CONNECTION_NAME.test(name)) return 'Start with a letter or number. Use letters, numbers, spaces and . & \' ( ) + / , : - only, 40 at most.'
  const slug = slugOfName(name)
  if (!/^[a-z][a-z0-9]{1,23}$/.test(slug)) return 'Use at least 2 letters or numbers, and start with a letter.'
  if (RESERVED_SLUGS.includes(slug)) return 'Inhouse already uses that name.'
  return null
}
/** Why the about line can't be used, in words, or null. */
export const aboutProblem = (about: string): string | null => (ABOUT.test(about) ? null : "Use letters, numbers, spaces and . , & ' ( ) : ; ! ? / - only, 160 at most.")

/** Whether the typed name and about line can be saved. */
export const detailsOk = (name: string, about: string): boolean => nameProblem(name) === null && aboutProblem(about) === null

/** The host of the page the person signs in at, named before they leave: the authorize address's, else the login server's. */
export function signInHost(d: Pick<ConnectionDestinations, 'authorize' | 'issuer'>): string | null {
  const url = d.authorize ?? d.issuer
  return url === null ? null : hostOf(url)
}

/** How a detect answer reads on screen. `open` goes straight to the review; `refused` is a notice in the address step. */
export type Found = 'open' | 'signin' | 'app' | 'key' | 'connector' | 'refused'
const FOUND: Record<DetectAnswer['outcome'], Found> = { open: 'open', signin: 'signin', signin_needs_app: 'app', key: 'key', blocked: 'refused', not_mcp: 'connector' }
/**
 * An address with no MCP server is offered the built connector choice only when detect named one the hub carries (`connector`, the id
 * route 161 takes); with none named it is refused in the address step like any other answer we can't use.
 */
export function foundOf(d: Pick<DetectAnswer, 'outcome' | 'connector'>): Found {
  const kind = FOUND[d.outcome]
  return kind === 'connector' && d.connector === null ? 'refused' : kind
}

/** The key's place before anyone edits it: `Authorization: Bearer <key>`, the common one. */
export const DEFAULT_KEY_PLACE = { header: 'Authorization', prefix: 'Bearer ' } as const
const TOKEN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/
const FORBIDDEN_HEADERS = ['host', 'content-length', 'cookie']
/** Why the key's header can't be used, in words, or null. The hub checks the same rules again. */
export function keyPlaceProblem(place: { header: string; prefix: string }): string | null {
  const h = place.header.trim()
  if (!TOKEN.test(h)) return 'The header name is letters, numbers and - only.'
  const low = h.toLowerCase()
  if (FORBIDDEN_HEADERS.includes(low) || low.startsWith('mcp-')) return "That header can't carry a key."
  if (low === 'authorization' && !/^[A-Za-z][A-Za-z0-9-]* $/.test(place.prefix)) return 'Use a word and a space, such as "Bearer ".'
  if (/[^\x20-\x7e]/.test(place.prefix) || place.prefix.length > 32) return 'The prefix is 32 plain characters at most.'
  return null
}
/** Why a key or a client secret can't be sent, in words that never repeat it, or null: 1 to `max` printable characters with no space (the contract's rule for route 166). */
export function credentialProblem(value: string, max: number): string | null {
  if (value === '') return null
  return value.length <= max && /^[\x21-\x7e]+$/.test(value) ? null : "That has a space or a character we can't send. Paste it again."
}
/** The key's place as a line: `Authorization: Bearer <key>`. */
export const keyPlaceLine = (place: { header: string; prefix: string }): string => `${place.header}: ${place.prefix}<key>`

/** The ladder's four steps. */
/** Who a new connection is for: the team's, or the Admin's own. Chosen before it's made, and kept for its life. */
export type WhoUses = 'everyone' | 'me'

/** Said once the address step is done, beside the address. */
export const WHO_SUMMARY: Record<WhoUses, string> = { everyone: 'Everyone', me: 'Only you' }

export type StepId = 'address' | 'signin' | 'review' | 'connected'
export const STEP_IDS: readonly StepId[] = ['address', 'signin', 'review', 'connected']

const STEP: Record<ConnectionDetail['state'], StepId> = {
  waiting_signin: 'signin', sign_in_again: 'signin', waiting_key: 'signin', needs_key: 'signin', needs_review: 'review', unavailable: 'review', live: 'connected',
}
/** Where a prepared connection stands, by the hub's word. `live` is done; a list that can't be read just now is still the review. */
export const stepOfState = (state: ConnectionDetail['state']): StepId => STEP[state]

/** A tool the review can confirm: one the hub left out (`rejected`) is named with why, one that's `gone` isn't shown. */
export const selectable = (t: ConnectionTool): boolean => t.hidden === null || t.hidden === 'changed'

/**
 * Defaults apply on connect only: while no tool of the connection has been confirmed (the hub refuses them after). The
 * review then shows what the hub will set and sends `defaults`; after that every change is an Admin's own box or switch.
 */
export const firstConnect = (tools: readonly ConnectionTool[]): boolean => tools.every(t => t.confirmedHash === null)

const byName = (a: ConnectionTool, b: ConnectionTool) => a.name.localeCompare(b.name)
const rejectedTools = (tools: readonly ConnectionTool[]): ConnectionTool[] => tools.filter(t => t.hidden === 'rejected').sort(byName)

/**
 * The connect review's lists, by the start the hub gave each tool (route 168's `start`, the hub's defaults.ts decides it):
 * Always allow, Needs approval and Blocked. `rejected`: the tools the hub left out, each with its reason.
 */
export function startGroups(tools: readonly ConnectionTool[]): { on: ConnectionTool[]; ask: ConnectionTool[]; off: ConnectionTool[]; rejected: ConnectionTool[] } {
  const open = tools.filter(t => t.start !== null).sort(byName)
  return {
    on: open.filter(t => t.start === 'read'),
    ask: open.filter(t => t.start === 'ask'),
    off: open.filter(t => t.start === 'off'),
    rejected: rejectedTools(tools),
  }
}

/** The connect review's footer: how many tools start in each of the three levels. */
export const startTally = (on: number, ask: number, off: number): string =>
  `${on} always allowed, ${ask} ${ask === 1 ? 'needs' : 'need'} approval, ${off} blocked`

/** What the defaults send: each tool the page showed, at the hash it showed. The hub sets each one's mode. */
export const defaultTools = (tools: readonly ConnectionTool[]): { name: string; defHash: string }[] =>
  tools.filter(t => t.start !== null).map(t => ({ name: t.name, defHash: t.defHash }))

/** How many tools a confirm left in each mode. */
export type ModeCounts = { read: number; write: number; ask: number; off: number }
export const countModes = (modes: readonly string[]): ModeCounts => ({
  read: modes.filter(m => m === 'read').length, write: modes.filter(m => m === 'write').length, ask: modes.filter(m => m === 'ask').length, off: modes.filter(m => m === 'off').length,
})
/** The counts as a line: "3 always allowed, 1 needs approval, 2 blocked." A read and a write that runs are both always allowed. */
export function countsLine(c: ModeCounts): string {
  const allowed = c.read + c.write
  const parts = [
    allowed > 0 ? `${allowed} always allowed` : null,
    c.ask > 0 ? `${c.ask} ${c.ask === 1 ? 'needs' : 'need'} approval` : null,
    c.off > 0 ? `${c.off} blocked` : null,
  ].filter(p => p !== null)
  return parts.length === 0 ? 'Nothing is allowed yet.' : `${parts.join(', ')}.`
}

/**
 * What the agent may do now, in words: reads, writes that run, tools that need approval, and blocked ones. A server
 * that marks none of its tools read-only is still usable (each use asks first), so the first line never says it isn't.
 */
export function connectedLine(name: string, c: ModeCounts): string {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  return [
    c.read > 0 ? `Your Inhouse agent can read ${name} now.`
      : c.write + c.ask > 0 ? `Your Inhouse agent can use ${name} now.` : `Your Inhouse agent can't use anything in ${name} yet.`,
    c.write > 0 ? `${plural(c.write, 'write runs', 'writes run')} without asking.` : null,
    c.ask > 0 ? `${plural(c.ask, 'tool needs', 'tools need')} approval before each use.` : null,
    c.off > 0 ? `${plural(c.off, 'tool is', 'tools are')} blocked until an admin allows ${c.off === 1 ? 'it' : 'them'} from the tool's page.` : null,
  ].filter(p => p !== null).join(' ')
}

/**
 * What each tool starts as in a review after connect (a changed or new tool): a tool confirmed at this definition keeps
 * its mark; any other starts unchecked, whatever its class, so an Admin chooses each new or changed read.
 */
export function startMarks(tools: readonly ConnectionTool[]): Record<string, boolean> {
  const marks: Record<string, boolean> = {}
  for (const t of tools) {
    if (!selectable(t)) continue
    marks[t.name] = t.confirmedHash === t.defHash && t.mode === 'read'
  }
  return marks
}

/** The two lists, fixed when the snapshot loads (the server's own hint) so a row doesn't jump when it's checked; the person decides in the boxes. */
export function groupTools(tools: readonly ConnectionTool[], marks: Record<string, boolean>): { reads: ConnectionTool[]; writes: ConnectionTool[]; rejected: ConnectionTool[] } {
  const open = tools.filter(selectable).sort(byName)
  return {
    reads: open.filter(t => marks[t.name] === true),
    writes: open.filter(t => marks[t.name] !== true),
    rejected: rejectedTools(tools),
  }
}

/** The review's tally: how many tools are checked as reads, how many aren't. */
export function tally(tools: readonly ConnectionTool[], marks: Record<string, boolean>): { reads: number; writes: number } {
  const open = tools.filter(selectable)
  const reads = open.filter(t => marks[t.name] === true).length
  return { reads, writes: open.length - reads }
}

/**
 * The confirm's tools: each one the person saw, at the hash they saw, as a read or a write. A write starts Ask each time
 * (every use waits for an approval, decision 0033); only a tool already On at this same definition, on this same
 * connection generation (`hidden === null`), stays On, so a review never turns a write On by itself: a rebind keeps the
 * hash but marks the tool `changed`, and it goes back to Ask each time. The tool page's Permissions tab sets one Always allow.
 * A tool an Admin blocked stays Blocked the same way: a review of another tool never opens it again.
 */
export function confirmTools(tools: readonly ConnectionTool[], marks: Record<string, boolean>): { name: string; defHash: string; mode: 'read' | 'write' | 'ask' | 'off' }[] {
  return tools.filter(selectable).map(t => ({
    name: t.name, defHash: t.defHash,
    mode: marks[t.name] === true ? 'read' as const : (t.mode === 'write' || t.mode === 'off') && t.hidden === null && t.confirmedHash === t.defHash ? t.mode : 'ask' as const,
  }))
}

/** A closed row's text: the whole description (nothing is cut; the open row adds the stored text and schema), else the title. */
export const summaryOf = (t: Pick<ConnectionTool, 'title' | 'description'>): string => (t.description.trim() !== '' ? t.description : t.title ?? '')
