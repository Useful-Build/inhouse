// Connecting a tool by address: the screen's pure rules, apart from React so a test can pin each.
// What a pasted address becomes, what a host names a tool, which step a connection's state is, and what the review sends.
import type { ConnectionDestinations, ConnectionDetail, ConnectionTool, DetectAnswer, PrepareConnectionInput } from '../../../agent/types'
import { CONNECT_REASON_TEXT } from '../../../../shared/connect-reasons'
import { CONNECTION_NAME, catalogEntryFor, personalSlugOf, slugOfName } from '../../../../shared/catalog'
import { knownNameForEndpoint } from '../../../../shared/known-logo'
export { settingsFor } from './known-servers'

/**
 * Slugs no connection may take, as the shared contract's list: flow.test.ts keeps the two equal. `slack` stays: it is the
 * brand's own server in a script (`tools.slack` and its compiled post), so a connection slug `slack` would share its names.
 */
export const RESERVED_SLUGS: readonly string[] = ['shopify', 'slack', 'code', 'inhouse', 'member', 'index']

/** Two addresses that are the same one, as a URL reads them. */
export const sameAddress = (a: string, b: string): boolean => {
  try { return new URL(a).href === new URL(b).href } catch { return false }
}

/** A connection's account id, `mcp:<slug>`. */
export const idOfSlug = (slug: string): string => `mcp:${slug}`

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
const SIGNIN_PARTS: [keyof SignInAddresses, string][] = [
  ['issuer', 'Who you sign in with'], ['authorize', 'Sign-in page'], ['token', 'Where Inhouse picks up the sign-in'], ['registration', 'Where Inhouse registers itself'],
  ['revoke', 'Where Inhouse signs out'], ['metadata', 'Details read from'],
]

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
export { personalSlugOf, slugOfName }

/** The tool's name before anyone edits it: the host's first useful label, capitalised ("mcp.kestreldesk.com" gives "Kestreldesk"). */
export function nameOfHost(host: string): string {
  const labels = host.replace(/:\d+$/, '').toLowerCase().split('.').filter(l => l !== '')
  // Slack's own server is named so its slug isn't the reserved `slack` ("Slack workspace" gives `slackworkspace`).
  if (labels.length >= 2 && labels[labels.length - 2] === 'slack' && labels[labels.length - 1] === 'com') return 'Slack workspace'
  // GitHub's own server lives under githubcopilot.com: it is GitHub's, so it's named that.
  if (labels.length >= 2 && labels[labels.length - 2] === 'githubcopilot' && labels[labels.length - 1] === 'com') return 'GitHub'
  const body = labels.length > 2 ? labels.slice(0, -1) : labels.length === 2 ? [labels[0]!] : labels
  const label = body.find(l => !SKIP_LABELS.has(l)) ?? body[body.length - 1] ?? ''
  const words = label.replace(/[^a-z0-9]+/g, ' ').trim()
  return words === '' ? '' : words.charAt(0).toUpperCase() + words.slice(1)
}

/** The name the dialog starts with for an address: a catalog tool's or a known address's own, else one from its host. */
export const defaultName = (address: string): string =>
  catalogEntryFor(address)?.name ?? knownNameForEndpoint(address) ?? (nameOfHost(hostOf(address)) || 'Tool')

const ABOUT = /^[\p{L}\p{N} .,&'():;!?/-]{0,160}$/u

/** Why a name can't be kept as a tool's name, in words, or null: its characters only (a connection's slug never changes after it's made). */
export const nameTextProblem = (name: string): string | null =>
  CONNECTION_NAME.test(name) ? null : 'Start with a letter or number. Use letters, numbers, spaces and . & \' ( ) + / , : - only, 40 at most.'
/**
 * Why a name can't be used, in words, or null. Checked against the slug the connection will really get: the team's comes
 * from the name's a to z and 0 to 9 alone, a personal one adds random characters, so any name will do (the fixed suffix
 * here only stands in for them).
 */
export function nameProblem(name: string, who: WhoUses): string | null {
  const text = nameTextProblem(name)
  if (text !== null) return text
  const slug = who === 'me' ? personalSlugOf(name, 'aaaa') : slugOfName(name)
  if (!/^[a-z][a-z0-9]{1,23}$/.test(slug)) {
    // A letter outside a to z counts for nothing above, so "letters" alone would not say why.
    return /(?![a-z])\p{L}/iu.test(name)
      ? 'For the whole team, use at least 2 letters or numbers from A to Z, and start with a letter. Or pick Just me.'
      : 'Use at least 2 letters or numbers, and start with a letter.'
  }
  if (RESERVED_SLUGS.includes(slug)) return 'Inhouse already uses that name.'
  return null
}
/** Why the about line can't be used, in words, or null. */
export const aboutProblem = (about: string): string | null => (ABOUT.test(about) ? null : "Use letters, numbers, spaces and . , & ' ( ) : ; ! ? / - only, 160 at most.")

/** Whether the typed name and about line can be saved. */
export const detailsOk = (name: string, about: string, who: WhoUses): boolean => nameProblem(name, who) === null && aboutProblem(about) === null

/** The host of the page the person signs in at, named before they leave: the authorize address's, else the login server's. */
export function signInHost(d: Pick<ConnectionDestinations, 'authorize' | 'issuer'>): string | null {
  const url = d.authorize ?? d.issuer
  return url === null ? null : hostOf(url)
}

/** How a detect answer reads on screen. `open` goes straight to its tools; `refused` is a notice in the address step. */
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

/**
 * The steps window's one line under its title, for a sign-in, the team's own app or a key: what was found, what a renewal
 * asks, or where the browser is going. `line`: a catalog tool's own line, for a plain sign-in.
 */
export function foundSub(o: { name: string; kind: Found | null; renew: 'signin' | 'key' | null; keyInstead: boolean; leaving: boolean; loginHost: string | null; line: string | null }): string {
  const { name } = o
  if (o.keyInstead) return `Use your ${name} API key instead of signing in.`
  if (o.leaving) return `Opening ${o.loginHost ?? name}.`
  if (o.renew === 'signin') return `${name} signs in with your ${name} account.`
  if (o.renew === 'key') return `${name} connects with an API key.`
  if (o.kind === 'key') return `Found it. ${name} connects with an API key.`
  if (o.kind === 'app') return `Found it. ${name} needs your team's own app.`
  return o.line ?? `Found it. Sign in with your ${name} account.`
}

/** Where a login server's app ID and secret are. GitHub's own words for GitHub; anywhere else, the usual place. */
export function appWhere(host: string | null, name: string): string {
  if (host === 'github.com') return 'On github.com, open Settings, Developer settings, OAuth Apps, then your app. The ID is at the top. Make a new secret below it.'
  return `In ${host ?? name}'s developer settings, open the app you registered. Its client ID is on its page. Make a new client secret there and paste it once.`
}
/** Where an API key is made. GitHub's own words for GitHub; anywhere else, the usual place. */
export function keyWhere(host: string | null, name: string): string {
  if (host === 'api.githubcopilot.com') return 'On github.com, open Settings, Developer settings, Personal access tokens, then Fine-grained tokens. Make one for Inhouse with only the access it needs.'
  return `In ${name}'s settings, usually under API, Developers or Integrations. Make a key there for Inhouse, then paste it here.`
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

/** Who a new connection is for: the team's, or the Admin's own. Chosen before it's made, and kept for its life. */
export type WhoUses = 'everyone' | 'me'

/** Where a connect stands: the dialog's view. */
export type StepId = 'address' | 'signin' | 'review' | 'connected'

const STEP: Record<ConnectionDetail['state'], StepId> = {
  waiting_signin: 'signin', sign_in_again: 'signin', waiting_key: 'signin', needs_key: 'signin', needs_review: 'review', unavailable: 'review', live: 'connected',
}
/** Where a prepared connection stands, by the hub's word. `live` is done; a list that can't be read just now is still the review. */
export const stepOfState = (state: ConnectionDetail['state']): StepId => STEP[state]

/**
 * Defaults apply on connect only: while no tool of the connection has been confirmed (the hub refuses them after). The
 * review then shows what the hub will set and sends `defaults` when nothing moved; after that every change is an Admin's own level.
 */
export const firstConnect = (tools: readonly ConnectionTool[]): boolean => tools.every(t => t.confirmedHash === null)

const byName = (a: ConnectionTool, b: ConnectionTool) => a.name.localeCompare(b.name)
/** The tools the hub left out, each with its reason, by name. */
export const rejectedTools = (tools: readonly ConnectionTool[]): ConnectionTool[] => tools.filter(t => t.hidden === 'rejected').sort(byName)

/** The connect review's footer: how many tools start in each of the three levels. */
export const startTally = (on: number, ask: number, off: number): string =>
  `${on} always allowed, ${ask} ${ask === 1 ? 'needs' : 'need'} approval, ${off} blocked`

/** What the defaults send: each tool the page showed, at the hash it showed. The hub sets each one's mode. */
export const defaultTools = (tools: readonly ConnectionTool[]): { name: string; defHash: string }[] =>
  tools.filter(t => t.start !== null).map(t => ({ name: t.name, defHash: t.defHash }))

/**
 * What a first connect sets with no review: every tool the hub can confirm at its start (a read Always allowed, anything
 * else, a tool the hub can't class included, Ask each time). It never trusts the tool with other tools' data: a connect
 * from the dialog and one from a chat card start the same, untrusted; trust is an Admin's own click, on Connected for a
 * tool made to receive store data, else on the tool page. Null when
 * it isn't a first connect (an Admin reviews a changed or new tool) or nothing can be confirmed (the review says so,
 * with a way to read again).
 */
export function connectDefaults(tools: readonly ConnectionTool[]): { body: { defaults: { name: string; defHash: string }[] }; counts: ModeCounts } | null {
  const defaults = defaultTools(tools)
  if (!firstConnect(tools) || defaults.length === 0) return null
  return { body: { defaults }, counts: countModes(tools.flatMap(t => (t.start === null ? [] : [t.start]))) }
}

/** How many tools a confirm left in each mode. */
export type ModeCounts = { read: number; write: number; ask: number; off: number }
export const countModes = (modes: readonly string[]): ModeCounts => ({
  read: modes.filter(m => m === 'read').length, write: modes.filter(m => m === 'write').length, ask: modes.filter(m => m === 'ask').length, off: modes.filter(m => m === 'off').length,
})
/**
 * The connected line: how many of the tool's tools the agent can use now (always allowed or asking first; a blocked one
 * isn't usable) and, for a team's connection, that the whole team can.
 */
export function usableLine(name: string, c: ModeCounts, personal: boolean): string {
  const n = c.read + c.write + c.ask
  if (n === 0) return `Your Inhouse agent can't use any ${name} tools yet.`
  return `Your Inhouse agent can use ${n} ${name} ${n === 1 ? 'tool' : 'tools'}${personal ? '' : ', for the whole team'}.`
}

/**
 * Route 161's move back to the sign-in a refused key replaced: "Use an API key instead" moved `from` to the key path as
 * `moved`, and the tool refused the key. The hub takes it only while no key works, so the connection can sign in again
 * (or take another key) without Remove and connect again. Null when `from` has no address to go back to.
 */
export function backToSignIn(from: ConnectionDetail, moved: ConnectionDetail): PrepareConnectionInput | null {
  if (from.transport !== 'https' || from.destinations === null) return null
  return {
    slug: moved.slug, name: moved.name, about: moved.about, rebind: { generation: moved.generation },
    binding: { transport: 'https', path: 'signin', destinations: from.destinations, settings: from.settings },
    ...(moved.personal ? { personal: true } : {}),
  }
}
