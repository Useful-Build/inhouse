// A link a connected tool returned as a link of its own. Such a link may be shown as a link in the chat even though it
// carries that tool's ids, which the leak check would otherwise remove: a tool's own ids going back to that tool's own
// site isn't a leak. This file is the one rule for what such a link may look like, for every side: the hub picks the
// links out of a tool's answer and holds each to its connection's reviewed hosts (`toolLinkKey`), the egress checks the
// shape again before it records one, and the chat checks it once more before it draws one (`toolLinkShape`).
//
// The rule only ever narrows what the answer check already allows: display only. It gives WebFetch, a tool's arguments
// and a typed link nothing.
//
// No imports but the host rules, as typed-links.ts: the hub bundles this file.
import { HOSTNAME, NUMERIC_TLD, VISIBLE_ASCII } from './typed-links.ts'
import { hasReservedLabel, isLocalHostName } from './webfetch-hosts.ts'

/** The longest tool link, in characters: room for a signed asset link's query. */
export const TOOL_LINK_MAX_CHARS = 2048
/** The most links one answer gives, and the most one stored text part carries: the first ones count. */
export const TOOL_LINKS_MAX = 64
/** The most link hosts one connection's review may name. */
export const TOOL_LINK_HOSTS_MAX = 8

/**
 * Whether a link's label reads as a web address (`https://`, `http://` or `www.` first), as the chat reads the label's
 * drawn text. The chat never draws such a link as a tool link unless the label names the link's own host, and the answer
 * check reads labels by this same rule.
 */
export const readsAsAddress = (label: string): boolean => /^(?:https?:\/\/|www\.)/i.test(label.trim())

/** Path segments and query names of a sign-in or consent page: a real vendor host serves those to anyone's app. */
const CONSENT_SEGMENTS: ReadonlySet<string> = new Set(['oauth', 'oauth2', 'authorize', 'consent', 'login', 'saml'])
const CONSENT_PARAMS: ReadonlySet<string> = new Set(['client_id', 'redirect_uri', 'response_type'])

/**
 * Percent-decoding that never throws: each `%XX` as its byte, and `+` as a space, as a form decoder (the query's own
 * rule) reads it. Enough to show an ASCII `://` or `//` however it was hidden.
 */
const decoded = (s: string): string => s.replace(/%([0-9a-f]{2})|\+/gi, (_, h: string | undefined) => (h === undefined ? ' ' : String.fromCharCode(Number.parseInt(h, 16))))
/**
 * As a browser reads an address, in the order the URL Standard's basic URL parser reads it
 * (https://url.spec.whatwg.org/#concept-basic-url-parser): every C0 control or space (U+0000 to U+0020) before and after
 * it dropped, then every tab and line break anywhere in it, and `\` the same as `/` (an https base makes the value
 * special). Nothing else: a non-ASCII space before it is part of a path.
 */
const asBrowser = (s: string): string => {
  let from = 0
  let to = s.length
  while (from < to && s.charCodeAt(from) <= 0x20) from++
  while (to > from && s.charCodeAt(to - 1) <= 0x20) to--
  return s.slice(from, to).replace(/[\t\n\r]/g, '').replaceAll('\\', '/')
}
/** `s` as written and after one and two rounds of decoding (the leak check's depth), each as a browser reads it. */
const forms = (s: string): string[] => [s, decoded(s), decoded(decoded(s))].map(asBrowser)
/** A value a redirect would follow off the site: `//host`, or a web scheme with or without its slashes (`https:host`). */
const ONWARD = /^(?:\/\/|https?:)/i

/**
 * A reviewed link host: an exact lower-case host name, or `*.` and one, which stands for exactly one more label (a
 * tenant's own subdomain), never the bare name and never two labels.
 */
export function isLinkHostEntry(entry: string): boolean {
  const host = entry.startsWith('*.') ? entry.slice(2) : entry
  return HOSTNAME.test(host) && !NUMERIC_TLD.test(host) && !isLocalHostName(host) && !hasReservedLabel(host)
}

/** Whether `host` (as the URL parser writes it) is one of `entries`. */
export function isLinkHost(host: string, entries: readonly string[]): boolean {
  return entries.some(e => {
    if (!e.startsWith('*.')) return e === host
    const dot = host.indexOf('.')
    return dot > 0 && host.slice(dot + 1) === e.slice(2)
  })
}

/**
 * The link as every side compares it, or null when it can never be a tool link, whatever host it names:
 *  - at most `TOOL_LINK_MAX_CHARS` of printable ASCII, so nothing a person can't see rides in it;
 *  - `https:` as given (an upgraded address isn't the one the tool gave), with no user name, password or port;
 *  - a public host name (no address literal, local name or punycode);
 *  - spelled as the URL parser writes it, so the key is the text itself and nobody can disagree on "the same link"
 *    (a bare origin may leave out its `/`);
 *  - no address inside it (`://` anywhere after the host, or a query value that is one (`ONWARD`), read as a browser
 *    does, as written and after one and two rounds of decoding): that is what an open redirect looks like;
 *  - no sign-in or consent page (`CONSENT_SEGMENTS`, `CONSENT_PARAMS`).
 * The query and the fragment are otherwise kept as given: signed asset links and deep links need them.
 */
export function toolLinkShape(raw: string): string | null {
  if (raw.length > TOOL_LINK_MAX_CHARS || !VISIBLE_ASCII.test(raw)) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return null
  const host = url.hostname
  if (!HOSTNAME.test(host) || NUMERIC_TLD.test(host) || isLocalHostName(host) || hasReservedLabel(host)) return null
  if (raw !== url.href && `${raw}/` !== url.href) return null
  if (forms(url.pathname + url.search + url.hash).some(f => f.includes('://'))) return null
  for (const [name, value] of url.searchParams) {
    if (CONSENT_PARAMS.has(name.toLowerCase())) return null
    if (forms(value).some(f => ONWARD.test(f))) return null
  }
  if (forms(url.pathname).some(f => f.split('/').some(segment => CONSENT_SEGMENTS.has(segment.toLowerCase())))) return null
  return url.href
}

/** `toolLinkShape`, for a link whose host is one of its connection's reviewed `hosts` (`isLinkHost`). */
export function toolLinkKey(raw: string, hosts: readonly string[]): string | null {
  const key = toolLinkShape(raw)
  return key !== null && isLinkHost(new URL(key).hostname, hosts) ? key : null
}

/** The first `TOOL_LINKS_MAX` distinct keys among `candidates`, in order. */
export function toolLinkKeys(candidates: readonly string[], hosts: readonly string[]): string[] {
  const keys = new Set<string>()
  for (const c of candidates) {
    if (keys.size >= TOOL_LINKS_MAX) break
    const key = toolLinkKey(c, hosts)
    if (key !== null) keys.add(key)
  }
  return [...keys]
}
