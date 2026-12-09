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

/**
 * Whether a lone value after `name:` is a credential, not prose ("Password: required"). A credential holds a digit, a
 * symbol or a capital inside. A header-style name (`x-api-key`, `X-Shopify-Access-Token`: hyphenated, so not a word in
 * a sentence) takes any value of 12 characters or more, letters only included, as no English word after it is that long.
 */
export const credentialShaped = (v: string, name: string): boolean =>
  v.length >= 6 && (/[0-9+/=_~%.-]/.test(v) || /.[A-Z]/.test(v) || (v.length >= 12 && /^-*[A-Za-z0-9]+-/.test(name)))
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
