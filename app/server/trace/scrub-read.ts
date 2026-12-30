// The trace scrubber's value readers (scrub.ts): where a credential's value ends, in a quoted string, bare, or on a header
// line, and whether a lone value after a name is a credential or prose.
import { levelAt } from './scrub-known.ts'
import type { Levels } from './scrub-known.ts'

/**
 * Where a string's content ends: the first backslash before its closing quote. The string opened with `quote` after `k`
 * backslashes (its escape level), and a quote closes it when the backslashes before it are `k` plus a whole number of
 * escaped backslash pairs at that level. A raw line break or the end of the text also ends it.
 */
export function stringEnd(text: string, from: number, quote: string, k: number, levels: Levels, level: number): number {
  let run = 0
  for (let j = from; j < text.length; j++) {
    const c = text[j]
    if (c === '\\') {
      run++
      continue
    }
    if (levelAt(levels, j) <= level) {
      if (c === quote && run >= k && (run - k) % (2 * k + 2) === 0) return j - k
      if (c === '\n' || c === '\r') return j
    }
    run = 0
  }
  return text.length
}

const BARE_STOP = '&"\'<>#;,){}[]|`^'
const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v'

/** Where an unquoted value ends. An escaped slash or `\uXXXX` stays inside it (a JSON encoder writes `4\/0Af...`). */
export function bareEnd(text: string, from: number, levels: Levels, level: number): number {
  let j = from
  while (j < text.length) {
    const c = text[j]!
    if (levelAt(levels, j) > level) {
      j++
      continue
    }
    if (c === '\\') {
      let k = j
      while (text[k] === '\\') k++
      if (text[k] === '/' || text[k] === 'u') {
        j = k + 1
        continue
      }
      break
    }
    if (isSpace(c) || BARE_STOP.includes(c)) break
    j++
  }
  // A full stop or `!` closing a sentence ("... password=hunter2.") stays outside.
  while (j > from && '.!?:'.includes(text[j - 1]!)) j--
  return j
}

/**
 * Where a header line's value ends: a raw or escaped line break, or the quote that closes the string holding the line.
 * A quoted auth parameter (`nonce="..."` in a Digest header, escaped or not) is read through.
 */
export function lineEnd(text: string, from: number, levels: Levels, level: number): number {
  let j = from
  let last = ''
  while (j < text.length) {
    const c = text[j]!
    if (levelAt(levels, j) > level) {
      j++
      continue
    }
    if (c === '\n' || c === '\r') break
    if (c === '\\' || c === '"' || c === "'") {
      let k = j
      while (text[k] === '\\') k++
      const next = text[k]
      if (k > j && (next === 'n' || next === 'r')) break
      if (next === '"' || next === "'") {
        if (last !== '=') break
        const end = stringEnd(text, k + 1, next, k - j, levels, level)
        j = Math.min(text.length, end + (k - j) + 1)
        last = next
        continue
      }
      j = k
      continue
    }
    if (!isSpace(c)) last = c
    j++
  }
  return j
}

export const AUTH_SCHEME =
  /(?:bearer|basic|digest|token|api-?key|aws4-hmac-sha256|aws|negotiate|ntlm|oauth|hawk|hoba|mutual|scram-sha-(?:1|256)|vapid|dpop|mac|sharedkey|ssws|key|geniekey|splunk)[ \t+]+[^\s]/iy

/** An auth scheme that ends its line, the credential (16 characters or more, a digit among them) on the next. */
export const AUTH_NEXT_LINE =
  /(?:bearer|token)[ \t]{0,8}(?:\r\n|\n|\\r\\n|\\n)[ \t]{0,8}(?=[A-Za-z._~+/-]{0,256}[0-9])(?=[A-Za-z0-9._~+/=-]{16,}(?![A-Za-z0-9._~+/=:-]))/iy

const COOKIE_PAIR = /;[ \t+]{0,3}[A-Za-z_][A-Za-z0-9_.-]{0,63}=/y

/** Where a cookie string written after `=` (`a=b; c=d`), whose first pair ends at `end`, ends. */
export function cookieEnd(text: string, end: number, levels: Levels, level: number): number {
  for (;;) {
    COOKIE_PAIR.lastIndex = end
    if (!COOKIE_PAIR.test(text)) return end
    end = bareEnd(text, COOKIE_PAIR.lastIndex, levels, level)
  }
}

// The name after the root may be missing: a key found inside it leaves only the root once its marker stands.
const ENV_OR_REQUEST_READ = /^(?:process\.env|import\.meta\.env|req(?:uest)?\.(?:body|query|params))(?:\.[A-Za-z_][A-Za-z0-9_]{0,63})?$/
// `z.string()`, `tokenizer.encode(text)`: the `)` must follow, as a password may hold a `.` and a `(`.
const METHOD_CALL = /^[a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*){1,3}\((?:[a-z][A-Za-z0-9]*)?$/

/** Whether a lone value after `name:` is source code that reads or builds the value, followed there by `next`. */
export const readsCode = (value: string, next: string | undefined): boolean =>
  ENV_OR_REQUEST_READ.test(value) || (next === ')' && METHOD_CALL.test(value))

/** Status text after `Authorization:`, whose second word would otherwise read as a credential under an unlisted scheme. */
export const AUTH_STATUS = /(?:handled|expired)[ \t]{1,8}(?:automatically|[0-9]{4}-[0-9]{2}-[0-9]{2})(?=[.!?]?(?:$|[\r\n"',]|\\[nr"']))/iy

/**
 * Whether a lone value after `name:` is a credential, not prose ("Password: required"). A credential holds a digit, a
 * symbol or a capital inside. A header-style name (`x-api-key`, `X-Shopify-Access-Token`: hyphenated, so not a word in
 * a sentence) takes any value of 12 characters or more, letters only included, as no English word after it is that long.
 * Any other name takes any unbroken run of 20 characters or more, on length alone. Most long words of prose are shorter
 * ("Token: cryptographically random"); the rare longer one, or a long run in a script without spaces, is hidden too.
 */
export const credentialShaped = (v: string, name: string): boolean =>
  v.length >= 20 || (v.length >= 6 && (/[0-9+/=_~%.-]/.test(v) || /.[A-Z]/.test(v) || (v.length >= 12 && /^-*[A-Za-z0-9]+-/.test(name))))
/**
 * A lone value after `name:` longer than this is taken without the prose check. A turned-down value is read again from
 * the next name inside it (`password:password:...`), so only a short one may be turned down, or the scan is quadratic;
 * and an unbroken run this long is no word in a sentence.
 */
export const MAX_PROSE_VALUE = 64
// A scheme no list can hold (`Klaviyo-API-Key <key>`, `Bot <token>`): a word, then the credential.
export const AUTH_WORD = /[A-Za-z][A-Za-z0-9_.-]{0,40}[ \t+]{1,8}(?=([^\s"'\\,;&]{1,64}))/y
/** The word alone, for a credential that starts with a quote or escape: only a hit there makes it one. */
export const AUTH_WORD_ONLY = /[A-Za-z][A-Za-z0-9_.-]{0,40}[ \t+]{1,8}/y

const PEM_HEADER_LINE = /[A-Za-z][A-Za-z0-9-]{0,30}:[ \t+](?:(?!-----)[^\r\n\\]){0,256}/y
const LINE_BREAK = /[ \t]*(?:\r\n|\n|\r|\\r\\n|\\n|\\r)/y
// A blank line, the next block's BEGIN or END line, or a quote or `&` that may end the string or form field holding the
// block (base64 holds none of them). The first break never stops between a CR and its LF: one CRLF is not a blank line.
// A bare `-----` is no stop: a token on the next line may hold one (base64url), and its tail would be left behind.
const PEM_STOP = /(?:\r\n|\n|\r(?!\n)|\\r\\n|\\n|\\r(?!\\n))[ \t]*(?:\r\n|\n|\r|\\r\\n|\\n|\\r)|-----(?=BEGIN|END)|["'&]/g

/**
 * Where a block that starts at `start` with no END line stops. Nothing marks its end (a truncated value, or a key
 * pasted into one line), so it is read as wide as it can be: to a blank line, the next block, the end of the quoted
 * string or the form field that opened right before it, or the end of the text. A few words after a key are lost that way; none of the
 * key is, and nothing it swallowed (a header name) can leave a value behind it unread.
 */
export function truncatedPemEnd(text: string, levels: Levels, start: number, bodyStart: number): number {
  let i = bodyStart
  const skipBreak = (): boolean => {
    LINE_BREAK.lastIndex = i
    if (!LINE_BREAK.test(text)) return false
    i = LINE_BREAK.lastIndex
    return true
  }
  skipBreak()
  // An encrypted PEM or a PGP block opens with header lines and a blank line, which don't end it.
  let headers = false
  for (;;) {
    PEM_HEADER_LINE.lastIndex = i
    if (!PEM_HEADER_LINE.test(text)) break
    i = PEM_HEADER_LINE.lastIndex
    headers = true
    if (!skipBreak()) break
  }
  if (headers) skipBreak()
  const opener = text[start - 1]
  const quote = opener === '"' || opener === "'" ? opener : null
  // The string's escape level: a quote closes it only after as many backslashes as opened it (see `stringEnd`).
  let k = 0
  if (quote !== null) while (text[start - 2 - k] === '\\') k++
  const level = levelAt(levels, start - 1)
  PEM_STOP.lastIndex = i
  for (let m = PEM_STOP.exec(text); m !== null; m = PEM_STOP.exec(text)) {
    const c = m[0]
    if (c === '&' ? opener !== '=' : c !== quote) {
      if (c.length > 1) return m.index
      continue
    }
    if (c === '&') return m.index
    let run = 0
    while (text[m.index - 1 - run] === '\\') run++
    if (levelAt(levels, m.index) <= level && run >= k && (run - k) % (2 * k + 2) === 0) return m.index - k
  }
  return text.length
}

/**
 * Whether the region around `i` passes `test`, given the region and where it starts in `text`. A region ends at a
 * boundary character encoded no deeper than `level` (an encoded brace inside a value is data, not the end of its
 * object). The last region of each level is kept, so a left-to-right scan reads each region once.
 */
export function regionReader(text: string, levels: Levels, boundary: string, test: (region: string, start: number) => boolean): (i: number, level: number) => boolean {
  const last = new Map<number, { start: number; end: number; ok: boolean }>()
  const ends = (j: number, level: number): boolean => boundary.includes(text[j]!) && levelAt(levels, j) <= level
  return (i, level) => {
    let region = last.get(level)
    if (region === undefined || i < region.start || i >= region.end) {
      let start = i
      while (start > 0 && !ends(start - 1, level)) start--
      let end = i
      while (end < text.length && !ends(end, level)) end++
      region = { start, end, ok: test(text.slice(start, end), start) }
      last.set(level, region)
    }
    return region.ok
  }
}

/** Matches are looked for from `from`, and start before `until`. */
export interface Stretch {
  from: number
  until: number
}

// What a hit may read past the end of its line: an auth scheme to the token on the next (`AUTH_NEXT_LINE`), a quoted
// auth parameter left open (`resumesAt`). A key block may too, and is followed to its END line.
const SCHEME_LAST = /(?:bearer|token)[ \t]*\r?$/i
const BLOCK_EDGE = /-----(BEGIN|END)/g

/**
 * The furthest a quoted parameter left open on the line `words`, which ends at `end`, may take `lineEnd`: it goes on
 * past the break by the quote's own length, over a blank line where the quote is escaped. Any quote after an `=` counts,
 * whatever stands between: `lineEnd` passes over what is encoded deeper than the field it reads.
 */
function resumesAt(words: string, end: number): number {
  const sign = words.indexOf('=')
  if (sign === -1) return end
  let quote = 0
  // An escape run is read from its start only, or a long one is reread from every backslash.
  for (const m of words.slice(sign).matchAll(/(?<!\\)\\*["']/g)) quote = Math.max(quote, m[0].length)
  return end + quote
}

/**
 * Where a scan has to look to find every hit that runs into one of `values` (in order and apart), as a scan of the whole
 * text would: up to the value, from the nearest line before it that no hit runs into. Read line by line, once.
 */
export function stretchesBefore(text: string, levels: Levels, values: readonly { start: number; end: number }[]): Stretch[] {
  const out: Stretch[] = []
  // Where the reading of this line starts, and of the line that opened a key block not closed yet.
  let from = 0
  let block = Infinity
  // How far a parameter left open on a line before reads.
  let resumed = 0
  let v = 0
  for (let line = 0; v < values.length && line <= text.length; ) {
    let end = text.indexOf('\n', line)
    while (end !== -1 && levelAt(levels, end) > 0) end = text.indexOf('\n', end + 1)
    if (end === -1) end = text.length
    const words = text.slice(line, end)
    const edges = [...words.matchAll(BLOCK_EDGE)]
    for (; v < values.length && values[v]!.start <= end; v++) {
      const start = Math.min(from, block)
      const last = out.at(-1)
      if (last !== undefined && start <= last.until) last.until = values[v]!.start
      else out.push({ from: start, until: values[v]!.start })
    }
    // A block with no END line ends at the next one's BEGIN at the latest (`truncatedPemEnd`), so past this line only the
    // last one counts.
    if (edges.length > 0) block = edges.at(-1)![1] === 'BEGIN' ? from : Infinity
    const crossed = v > 0 && values[v - 1]!.end > end
    resumed = Math.max(resumed, resumesAt(words, end))
    if (!crossed && resumed <= end && !SCHEME_LAST.test(words)) from = end + 1
    line = end + 1
  }
  return out
}
