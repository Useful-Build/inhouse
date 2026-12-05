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
 * An http(s) link in running text, one candidate per match:
 * - an angle-bracket destination (`<https://…>`, an explicit delimiter): from the `<` to the first `>` after it, across a
 *   second `<` or a line break (groups 1 and 2: the space after `<`, the destination). It's kept exactly when nothing but
 *   the link is between the brackets; anything else (a space after `<` or inside, a non-breaking space, a second `<`, a
 *   line break) refuses it whole, and its contents are never read again as a bare link;
 * - an angle destination with no `>` at all: refused whole up to the end of its line (no group);
 * - a bare link: up to a space or an angle bracket (group 3), then cut only at a mark it plainly ends at (`bareLink`).
 */
const LINK_IN_TEXT = /<(\s*)(https?:\/\/[^>]*)>|<\s*https?:\/\/[^\n]*|\b(https?:\/\/[^\s<>]+)/giu
/**
 * Marks a bare link may end at: ASCII and curly quotes, guillemets, a backtick, an ellipsis, a dash and CJK punctuation
 * and brackets. A link that runs on past one (`Rubik’s_Cube`, `docs”/secret`) is refused, never cut there.
 */
const MARKS = new Set([...'"\'`“”‘’«»…—。，、（）「」'])
/** What may follow a mark when the link ends there: sentence and closing punctuation (and anything not ASCII, such as CJK text). */
const AFTER_MARK = new Set([...'.,;:!?)]}*~'])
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

/**
 * A bare candidate as the link it is, or null. With no mark in it, the whole run (trimmed). With one, the link ends at the
 * first mark only when everything after it in the run is another mark, sentence or closing punctuation, or not ASCII
 * (`“https://x.com/a”.`, `请看https://x.com/a，谢谢`); a printable ASCII character of any other kind after it means the
 * link runs on, and it's refused whole rather than cut to a shorter URL the person never typed.
 */
function bareLink(run: string): string | null {
  const chars = [...run]
  const at = chars.findIndex((c) => MARKS.has(c))
  if (at < 0) return trimTail(run)
  for (const c of chars.slice(at + 1)) {
    const ascii = c >= '\x21' && c <= '\x7e'
    if (ascii && !MARKS.has(c) && !AFTER_MARK.has(c)) return null
  }
  return trimTail(chars.slice(0, at).join(''))
}

/** One line without its inline code: a run of N backticks opens a span that closes only on a run of exactly N. */
function withoutInlineCode(line: string): string {
  let out = ''
  let i = 0
  while (i < line.length) {
    if (line[i] !== '`') {
      out += line[i++]
      continue
    }
    let j = i
    while (line[j] === '`') j++
    let k = j
    let close = -1
    while (k < line.length && close < 0) {
      if (line[k] !== '`') { k++; continue }
      let m = k
      while (line[m] === '`') m++
      if (m - k === j - i) close = m
      k = m
    }
    if (close < 0) {
      out += line.slice(i, j)
      i = j
    } else {
      out += ' '
      i = close
    }
  }
  return out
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
    out.push(withoutInlineCode(line))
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
    // An angle destination counts only with nothing but the link between its brackets; a bare run only as `bareLink` reads it.
    const link = m[2] !== undefined ? (m[1] === '' && !/[\s<]/u.test(m[2]) ? m[2] : null) : m[3] !== undefined ? bareLink(m[3]) : null
    const key = link === null ? null : typedLinkKey(link)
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
