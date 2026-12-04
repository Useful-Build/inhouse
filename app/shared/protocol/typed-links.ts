// A link the person typed (S-29, Wasim's decision on FS-S08 (3), 2026-12-03). In list mode, the exact URL a person typed in
// their own message may be read once in that turn, even when its site isn't listed: GET only, the egress's fixed headers,
// the leak check, a public address, and redirects only within the link's host and its www pair. The links come from the
// message's own text alone (`turns.text`), never its quote, an attachment, a tool result, a fetched page, a file or an
// earlier message, so text a model reads can't add one; and an exact URL leaves no room to add data to it.
//
// One rule for every side, so they can't disagree on what "exact" means: the BrandAgent picks the links out of the message
// (`typedLinksOf`), the runner's WebFetch hook lets a call through only when its URL is one of them (`typedLinkKey`), and
// the egress lets the first hop through only for a live turn on that runner that typed it, once. No imports but the host
// rules: the runner image bundles this folder alone.
import { hasReservedLabel, isLocalHostName } from './webfetch-hosts.ts'

/** The most links one message passes on: more than that and the rest are left out (the first ones count). */
export const TYPED_LINKS_MAX = 5
/** The longest typed link kept, in characters, as the URL parser writes it. */
export const TYPED_LINK_MAX_CHARS = 2048

/** Lowercase labels, at least two, no trailing dot: the protocol's `Hostname` rule. */
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/
/** A last label of digits or `0x` hex reads as an IPv4 literal to a URL parser. */
const NUMERIC_TLD = /\.(\d+|0x[0-9a-f]*)$/i

/**
 * A link as every side compares it, or null when it can never be read as a typed link: parsed by the URL parser, plain
 * http upgraded to https (WebFetch upgrades it too, so both name one request), the fragment dropped (never sent), and
 * refused with a user name or password, a port other than 443, an address literal, a local name, a reserved label
 * (punycode included, as the host list refuses it), or past `TYPED_LINK_MAX_CHARS`.
 */
export function typedLinkKey(raw: string): string | null {
  if (raw.length > TYPED_LINK_MAX_CHARS) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol === 'http:') url.protocol = 'https:'
  if (url.protocol !== 'https:') return null
  if (url.username !== '' || url.password !== '' || url.port !== '') return null
  url.hash = ''
  const host = url.hostname
  if (!HOSTNAME.test(host) || NUMERIC_TLD.test(host) || isLocalHostName(host) || hasReservedLabel(host)) return null
  return url.href.length <= TYPED_LINK_MAX_CHARS ? url.href : null
}

/** An http(s) link in running text: up to a space, a quote, an angle bracket or a backtick. */
const LINK_IN_TEXT = /\bhttps?:\/\/[^\s<>"'`]+/gi
/** Punctuation that ends a sentence (or Markdown emphasis) rather than the link. */
const TRAILING = /[.,;:!?*~]$/
const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/** A matched link without the sentence's punctuation after it, and without a closing bracket it never opened. */
function trimTail(link: string): string {
  let s = link
  for (;;) {
    const last = s.at(-1)!
    if (TRAILING.test(s)) s = s.slice(0, -1)
    else if (last in PAIRS && s.split(PAIRS[last]!).length < s.split(last).length) s = s.slice(0, -1)
    else return s
  }
}

/** The links a person typed in a message, as `typedLinkKey` writes them: in order, each once, at most `TYPED_LINKS_MAX`. */
export function typedLinksOf(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(LINK_IN_TEXT)) {
    const key = typedLinkKey(trimTail(m[0]))
    if (key !== null && !out.includes(key)) out.push(key)
    if (out.length === TYPED_LINKS_MAX) break
  }
  return out
}

/** The hosts a typed link's redirects may reach: its own and its www pair (`www.example.com` and `example.com`). */
export function typedRedirectHosts(link: string): string[] {
  const host = new URL(link).hostname
  const pair = host.startsWith('www.') ? host.slice(4) : `www.${host}`
  return HOSTNAME.test(pair) && pair.includes('.') && !isLocalHostName(pair) ? [host, pair] : [host]
}
