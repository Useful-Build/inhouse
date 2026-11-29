// Connecting a tool by address (Stage 1 M4-U1, N37 to N43): the screen's pure rules, apart from React so a test can pin each.
// What a pasted address becomes, what a host names a tool, which step a connection's state is, and what the review sends.
import type { ConnectionDestinations, ConnectionDetail, ConnectionTool, DetectAnswer } from '../../../agent/types'
import { CONNECT_REASON_TEXT } from '../../../../shared/connect-reasons'
export { KNOWN_SERVERS, settingsFor } from './known-servers'
export type { KnownServer } from './known-servers'

/** Slugs no connection may take (N35), as the shared contract's list: connect.test.ts keeps the two equal. */
export const RESERVED_SLUGS: readonly string[] = ['shopify', 'slack', 'code', 'inhouse', 'member', 'index']

/** A connection's account id, `mcp:<slug>`. */
export const idOfSlug = (slug: string): string => `mcp:${slug}`
/** The slug in a connection's account id, or null for any other id. */
export const slugOfId = (id: string): string | null => /^mcp:([a-z][a-z0-9]{1,23})$/.exec(id)?.[1] ?? null

export type Address = { ok: true; url: string } | { ok: false; text: string }

/**
 * What the person pasted, as the exact https address detect takes (no user part, query or fragment). A bare host gets
 * `https://`; `http://` and a query are refused in words, never fixed quietly. A site's root is its origin alone.
 */
export function parseAddress(raw: string): Address {
  const text = raw.trim()
  if (text === '') return { ok: false, text: "Paste the tool's address." }
  if (/^http:\/\//i.test(text)) return { ok: false, text: CONNECT_REASON_TEXT.address_not_https }
  let url: URL
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`) } catch { return { ok: false, text: "That doesn't look like an address." } }
  if (url.protocol !== 'https:') return { ok: false, text: CONNECT_REASON_TEXT.address_not_https }
  if (url.username !== '' || url.password !== '') return { ok: false, text: 'Leave the name and password out of the address.' }
  if (url.search !== '' || url.hash !== '') return { ok: false, text: 'Paste the address without anything after a ? or a #.' }
  // What detect's own address check takes (the contract's AddressSchema): a plain host, and the path's usual characters.
  const out = url.origin + (url.pathname === '/' ? '' : url.pathname)
  if (!/^https:\/\/[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?$/.test(out) || out.length > 2048) return { ok: false, text: "That doesn't look like an address." }
  return { ok: true, url: out }
}

/** The host of an address, or the address itself when it isn't one. */
export function hostOf(address: string): string {
  try { return new URL(address).host } catch { return address }
}

/** The address a person reads: host and path, no scheme. */
export function shortAddress(address: string): string {
  try { const u = new URL(address); return u.host + (u.pathname === '/' ? '' : u.pathname) } catch { return address }
}

const SKIP_LABELS = new Set(['mcp', 'api', 'www', 'app', 'apps', 'server'])
/** A slug from a name: lower-case letters and digits, 24 at most (a name's own letters, never a guess). */
export const slugOfName = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24)

/** The tool's name before anyone edits it: the host's first useful label, capitalised ("mcp.kestreldesk.com" gives "Kestreldesk"). */
export function nameOfHost(host: string): string {
  const labels = host.replace(/:\d+$/, '').toLowerCase().split('.').filter(l => l !== '')
  const body = labels.length > 2 ? labels.slice(0, -1) : labels.length === 2 ? [labels[0]!] : labels
  const label = body.find(l => !SKIP_LABELS.has(l)) ?? body[body.length - 1] ?? ''
  const words = label.replace(/[^a-z0-9]+/g, ' ').trim()
  return words === '' ? '' : words.charAt(0).toUpperCase() + words.slice(1)
}

const NAME = /^[\p{L}\p{N}][\p{L}\p{N} .&'-]{0,39}$/u
const ABOUT = /^[\p{L}\p{N} .,&'():;!?/-]{0,160}$/u

/** Why a name can't be used, in words, or null. The slug comes from it (N45), so it must leave at least a letter and a character. */
export function nameProblem(name: string): string | null {
  if (!NAME.test(name)) return 'Start with a letter or number. Use letters, numbers, spaces and . & \' - only, 40 at most.'
  const slug = slugOfName(name)
  if (!/^[a-z][a-z0-9]{1,23}$/.test(slug)) return 'Use at least 2 letters or numbers, and start with a letter.'
  if (RESERVED_SLUGS.includes(slug)) return 'Inhouse already uses that name.'
  return null
}
/** Why the about line can't be used, in words, or null. */
export const aboutProblem = (about: string): string | null => (ABOUT.test(about) ? null : "Use letters, numbers, spaces and . , & ' ( ) : ; ! ? / - only, 160 at most.")

/** Whether the typed name and about line can be saved. */
export const detailsOk = (name: string, about: string): boolean => nameProblem(name) === null && aboutProblem(about) === null

/** The host of the page the person signs in at, named before they leave (N40): the authorize address's, else the login server's. */
export function signInHost(d: Pick<ConnectionDestinations, 'authorize' | 'issuer'>): string | null {
  const url = d.authorize ?? d.issuer
  return url === null ? null : hostOf(url)
}

/** How a detect answer reads on screen. `open` goes straight to the review; `refused` is a notice in the address step. */
export type Found = 'open' | 'signin' | 'app' | 'key' | 'connector' | 'refused'
const FOUND: Record<DetectAnswer['outcome'], Found> = { open: 'open', signin: 'signin', signin_needs_app: 'app', key: 'key', blocked: 'refused', not_mcp: 'connector' }
export const foundOf = (o: DetectAnswer['outcome']): Found => FOUND[o]

/** The key's place before anyone edits it: `Authorization: Bearer <key>`, the common one. */
export const DEFAULT_KEY_PLACE = { header: 'Authorization', prefix: 'Bearer ' } as const
const TOKEN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/
const FORBIDDEN_HEADERS = ['host', 'content-length', 'cookie']
/** Why the key's header can't be used, in words, or null. The hub checks the same rules again (N42). */
export function keyPlaceProblem(place: { header: string; prefix: string }): string | null {
  const h = place.header.trim()
  if (!TOKEN.test(h)) return 'The header name is letters, numbers and - only.'
  const low = h.toLowerCase()
  if (FORBIDDEN_HEADERS.includes(low) || low.startsWith('mcp-')) return "That header can't carry a key."
  if (low === 'authorization' && place.prefix !== '' && !/^[A-Za-z0-9._~+-]+ $/.test(place.prefix)) return 'Use a word and a space, such as "Bearer ".'
  if (/[^\x20-\x7e]/.test(place.prefix) || place.prefix.length > 32) return 'The prefix is 32 plain characters at most.'
  return null
}
/** The key's place as a line: `Authorization: Bearer <key>`. */
export const keyPlaceLine = (place: { header: string; prefix: string }): string => `${place.header}: ${place.prefix}<key>`

/** The ladder's four steps. */
export type StepId = 'address' | 'signin' | 'review' | 'connected'
export const STEP_IDS: readonly StepId[] = ['address', 'signin', 'review', 'connected']

const STEP: Record<ConnectionDetail['state'], StepId> = {
  waiting_signin: 'signin', sign_in_again: 'signin', waiting_key: 'signin', needs_key: 'signin', needs_review: 'review', unavailable: 'review', live: 'connected',
}
/** Where a prepared connection stands, by the hub's word. `live` is done; a list that can't be read just now is still the review. */
export const stepOfState = (state: ConnectionDetail['state']): StepId => STEP[state]

/** A tool the review can confirm: a tool the hub left out (`rejected`, `gone`) is only counted. */
export const selectable = (t: ConnectionTool): boolean => t.hidden === null || t.hidden === 'changed'

/** What each tool starts as: a tool confirmed at this definition keeps its mark; any other starts a read only when the server says it only reads. */
export function startMarks(tools: readonly ConnectionTool[]): Record<string, boolean> {
  const marks: Record<string, boolean> = {}
  for (const t of tools) {
    if (!selectable(t)) continue
    marks[t.name] = t.confirmedHash === t.defHash && (t.mode === 'read' || t.mode === 'write') ? t.mode === 'read' : t.readOnlyHint === true
  }
  return marks
}

/** The two lists, fixed when the snapshot loads (the server's own hint) so a row doesn't jump when it's checked; the person decides in the boxes. */
export function groupTools(tools: readonly ConnectionTool[], marks: Record<string, boolean>): { reads: ConnectionTool[]; writes: ConnectionTool[]; left: number } {
  const open = tools.filter(selectable).sort((a, b) => a.name.localeCompare(b.name))
  return {
    reads: open.filter(t => marks[t.name] === true),
    writes: open.filter(t => marks[t.name] !== true),
    left: tools.length - open.length,
  }
}

/** The review's tally: how many tools are checked as reads, how many aren't. */
export function tally(tools: readonly ConnectionTool[], marks: Record<string, boolean>): { reads: number; writes: number } {
  const open = tools.filter(selectable)
  const reads = open.filter(t => marks[t.name] === true).length
  return { reads, writes: open.length - reads }
}

/** The confirm's tools: each one the person saw, at the hash they saw, as a read or a write (N43). */
export function confirmTools(tools: readonly ConnectionTool[], marks: Record<string, boolean>): { name: string; defHash: string; mode: 'read' | 'write' }[] {
  return tools.filter(selectable).map(t => ({ name: t.name, defHash: t.defHash, mode: marks[t.name] === true ? 'read' as const : 'write' as const }))
}

interface SchemaShape { properties?: unknown; required?: unknown }
const asRecord = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null)

/** A property's type in a few plain words: its listed values (`"open" | "solved"`), or its type, or `any`. */
function typeWords(p: unknown): string {
  const o = asRecord(p)
  if (!o) return 'any'
  if (Array.isArray(o.enum) && o.enum.length > 0 && o.enum.length <= 8) return o.enum.map(v => JSON.stringify(v)).join(' | ')
  if (typeof o.type === 'string') return o.type === 'array' ? 'list' : o.type
  if (Array.isArray(o.type)) return o.type.filter((t): t is string => typeof t === 'string').join(' | ') || 'any'
  return 'any'
}

/** What a tool can be given, one line per property: `status?  "open" | "solved"` (`?` for optional). At most 12 lines, then how many more. */
export function argumentLines(schema: Record<string, unknown>): string[] {
  const s = schema as SchemaShape
  const props = asRecord(s.properties)
  if (!props) return []
  const required = new Set(Array.isArray(s.required) ? s.required.filter((r): r is string => typeof r === 'string') : [])
  const names = Object.keys(props)
  const width = Math.min(24, Math.max(...names.map(n => n.length + (required.has(n) ? 0 : 1))))
  const lines = names.slice(0, 12).map(n => `${(required.has(n) ? n : `${n}?`).padEnd(width)}  ${typeWords(props[n])}`)
  return names.length > 12 ? [...lines, `and ${names.length - 12} more`] : lines
}

/** The first line of a tool's description, as the row's summary (the full text opens under it). */
export const summaryOf = (t: Pick<ConnectionTool, 'title' | 'description'>): string => {
  const first = t.description.split('\n').find(l => l.trim() !== '')?.trim() ?? ''
  return first !== '' ? first : t.title ?? ''
}
