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
/** The longest typed link kept, in characters, as typed and as the URL parser writes it. */
export const TYPED_LINK_MAX_CHARS = 1024
/** Printable ASCII, no space: a link with anything else (a zero-width space, a Unicode tag character) could carry hidden data. */
const VISIBLE_ASCII = /^[\x21-\x7e]+$/

/** Lowercase labels, at least two, no trailing dot: the protocol's `Hostname` rule. */
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/
/** A last label of digits or `0x` hex reads as an IPv4 literal to a URL parser. */
const NUMERIC_TLD = /\.(\d+|0x[0-9a-f]*)$/i

/**
 * A link as every side compares it, or null when it can never be read as a typed link: parsed by the URL parser, plain
 * http upgraded to https (WebFetch upgrades it too, so both name one request), the fragment dropped (never sent), and
 * refused with a user name or password, a port other than 443, an address literal, a local name, a reserved label
 * (punycode included, as the host list refuses it), past `TYPED_LINK_MAX_CHARS`, or with any character outside printable
 * ASCII as written (invisible characters a person can't see in what they pasted; percent-encoding is still fine).
 */
export function typedLinkKey(raw: string): string | null {
  if (raw.length > TYPED_LINK_MAX_CHARS || !VISIBLE_ASCII.test(raw)) return null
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

/**
 * An http(s) link in running text. Inside angle brackets (`<https://…>`, an explicit delimiter) the whole destination up
 * to the closing `>` is one candidate, kept exactly (group 1, with the `>` in group 2): if it holds a space, a
 * non-breaking space or anything else `typedLinkKey` refuses, or its `>` is missing, it's refused whole, never read as a
 * shorter bare link over its contents. A bare link runs up to a space, a quote (curly ones and guillemets too), an angle
 * bracket, a backtick, or the ellipsis, dash and CJK punctuation people write straight after a link with no space (group 3,
 * trimmed below).
 */
const LINK_IN_TEXT = /<(https?:\/\/[^<>\n]*)(>?)|\b(https?:\/\/[^\s<>"'`“”‘’«»…—。，、（）「」]+)/giu
/**
 * Punctuation that ends a sentence (or Markdown emphasis) rather than the link: ASCII, and the non-ASCII closing quotes,
 * ellipsis, dash and CJK punctuation a person types after a link. Anything non-ASCII left inside still refuses it.
 */
const TRAILING = /[.,;:!?*~”’»…—。，、）」]$/u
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

/**
 * A line that opens a fenced code block: three or more backticks with no backtick after them (```` ```x``` ```` on one line
 * is inline code, not a fence), or three or more tildes; up to three spaces in.
 */
const OPEN_FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/
/** A line that closes one: the marker alone (nothing after it but spaces), so "```js" inside a block doesn't close it. */
const CLOSE_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
/** An indented code line: four spaces or a tab in. */
const INDENTED = /^( {4}|\t)/
/** Inline code on one line: a run of backticks up to the next run of the same length. */
const INLINE_CODE = /(`+)[^`]*?\1/g

/**
 * The message as the person wrote it themselves, without the Markdown that holds pasted text (an email, a log, an agent's
 * answer) rather than a link they chose: quote lines (`>`) and the lines that lazily continue them up to a blank line;
 * fenced code blocks (closed only by a bare marker of the same kind and at least the same length; an unclosed fence runs
 * to the end); indented code (four spaces or a tab, after a blank line or at the start, until a line that isn't); and
 * inline code.
 */
function ownText(text: string): string {
  const out: string[] = []
  let fence: string | null = null
  let quote = false
  let indented = false
  let afterBlank = true
  for (const line of text.split(/\r?\n/)) {
    if (fence !== null) {
      const f = CLOSE_FENCE.exec(line)?.[1]
      if (f !== undefined && f[0] === fence[0] && f.length >= fence.length) fence = null
      continue
    }
    if (/^\s*$/.test(line)) {
      quote = false
      indented = false
      afterBlank = true
      continue
    }
    const wasBlank = afterBlank
    afterBlank = false
    if (INDENTED.test(line) && (indented || wasBlank)) {
      indented = true
      continue
    }
    indented = false
    const f = OPEN_FENCE.exec(line)?.[1]
    if (f !== undefined) {
      fence = f
      continue
    }
    if (/^\s*>/.test(line)) {
      quote = true
      continue
    }
    if (quote) continue
    out.push(line.replace(INLINE_CODE, ' '))
  }
  return out.join('\n')
}

/**
 * The links a person typed in a message, as `typedLinkKey` writes them: in order, each once, at most `TYPED_LINKS_MAX`;
 * never one in a quote or code (`ownText`), and never part of an angle-bracket destination that was refused.
 */
export function typedLinksOf(text: string): string[] {
  const out: string[] = []
  for (const m of ownText(text).matchAll(LINK_IN_TEXT)) {
    const key = m[1] !== undefined ? (m[2] === '>' ? typedLinkKey(m[1]) : null) : typedLinkKey(trimTail(m[3]!))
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
