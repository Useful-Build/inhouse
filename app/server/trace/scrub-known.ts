// The scrubber's known values and percent-decoding (scrub.ts): the needles a value the Worker holds is found by, a
// value a size cap cut short, and the decoded view with where each character came from and how deep it was encoded.

export const MARKER_START = '[secret:'
/** Values the Worker holds shorter than this are ignored: they would eat ordinary words. */
export const MIN_KNOWN_LENGTH = 8
/** Percent-encoding undone at most this many times: an encoded value in a redirect URL inside a redirect URL. */
export const MAX_DECODES = 3

// How many times each character of the decoded text was percent-encoded (null: none was). A reader ends a value only at
// a delimiter encoded no deeper than the `=` or quote that opened it: in `password=p%26ss` the `&` is data, while in
// `next=%2Fcb%3Fcode%3Dx%26state%3Dy` the encoded `&` ends the encoded `code`.
export type Levels = Uint8Array | null
export const levelAt = (levels: Levels, i: number): number => (levels === null ? 0 : levels[i]!)

export interface CutNeedle {
  needle: string
  /** `fail[i]`: the longest proper prefix of `needle.slice(0, i + 1)` that is also its suffix. */
  fail: Int32Array
}

// ---------- known values ----------

/** A needle that ends with the start of a marker could match across one on the next scrub. Never a real secret. */
const touchesMarker = (needle: string): boolean => {
  if (needle.includes(MARKER_START)) return true
  for (let i = 1; i < MARKER_START.length; i++) if (needle.endsWith(MARKER_START.slice(0, i))) return true
  return false
}

/** `known` as the strings to find in the decoded text: each value raw, JSON-escaped one to three times, and with `+` for spaces (a form body). */
export function knownNeedles(known: readonly string[]): string[] {
  const needles = new Set<string>()
  for (const value of known) {
    if (typeof value !== 'string' || value.length < MIN_KNOWN_LENGTH) continue
    const decoded = percentDecoded(value)
    for (const form of decoded === null ? [value] : [value, decoded.text]) {
      const forms = [form]
      // JSON in JSON in JSON is common in agent traces (a tool result quoting a request body), so three levels deep.
      let escaped = form
      for (let level = 1; level <= 3; level++) {
        escaped = JSON.stringify(escaped).slice(1, -1)
        forms.push(escaped, escaped.replaceAll('/', '\\/'))
      }
      for (const needle of forms.flatMap((f) => [f, f.replaceAll(' ', '+')])) if (!touchesMarker(needle)) needles.add(needle)
    }
  }
  // Longest first: a value that holds another goes whole.
  return [...needles].sort((a, b) => b.length - a.length)
}

export function failureTable(needle: string): Int32Array {
  const fail = new Int32Array(needle.length)
  for (let i = 1, k = 0; i < needle.length; i++) {
    while (k > 0 && needle[i] !== needle[k]) k = fail[k - 1]!
    if (needle[i] === needle[k]) k++
    fail[i] = k
  }
  return fail
}

const TRAILING_MARKER = /\[secret:[a-z_]+\]$/
const PARTIAL_ESCAPE = /%[0-9A-Fa-f]?$/

/**
 * Where a known value cut short by a size cap starts: the earliest start of a suffix of `text` that is a prefix of a
 * needle and at least `MIN_KNOWN_LENGTH` long, or -1. A cap applied before the scrub leaves such a start at the very end,
 * and the exact-match scan can't see it. KMP over the last needle-length characters keeps it linear in the needles.
 */
export function cutKnownStart(text: string, needles: readonly CutNeedle[]): number {
  // A cut inside a `%XX` leaves it undecoded: match up to it, and the hit takes it too.
  const end = text.length - (PARTIAL_ESCAPE.exec(text)?.[0].length ?? 0)
  let start = -1
  for (const { needle, fail } of needles) {
    let k = 0
    for (let i = Math.max(0, end - needle.length); i < end; i++) {
      while (k > 0 && (k === needle.length || text[i] !== needle[k])) k = fail[k - 1]!
      if (text[i] === needle[k]) k++
    }
    if (k >= MIN_KNOWN_LENGTH && (start === -1 || end - k < start)) start = end - k
  }
  if (start === -1) return -1
  // A start inside the marker a previous scrub left at the end would cut that marker up on every later scrub.
  const left = TRAILING_MARKER.exec(text)
  return left !== null && start > left.index ? -1 : start
}

// ---------- percent-encoding ----------

const hexValue = (c: number): number => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1)

/**
 * `text` with each `%XX` of an ASCII character decoded, and for each decoded character (plus the end) where it starts in
 * `text`; null when there is nothing to decode. Other bytes stay encoded: no secret syntax needs them.
 */
export function percentDecoded(text: string, levels: Levels = null): { text: string; from: Int32Array; levels: Uint8Array } | null {
  if (!text.includes('%')) return null
  const from = new Int32Array(text.length + 1)
  const decodedLevels = new Uint8Array(text.length)
  const parts: string[] = []
  let o = 0
  let plain = 0
  let any = false
  for (let i = 0; i < text.length; ) {
    if (text.charCodeAt(i) === 37 && i + 2 < text.length) {
      const hi = hexValue(text.charCodeAt(i + 1))
      const lo = hexValue(text.charCodeAt(i + 2))
      if (hi >= 0 && hi < 8 && lo >= 0) {
        parts.push(text.slice(plain, i), String.fromCharCode(hi * 16 + lo))
        decodedLevels[o] = 1 + Math.max(levelAt(levels, i), levelAt(levels, i + 1), levelAt(levels, i + 2))
        from[o++] = i
        i += 3
        plain = i
        any = true
        continue
      }
    }
    decodedLevels[o] = levelAt(levels, i)
    from[o++] = i
    i++
  }
  if (!any) return null
  parts.push(text.slice(plain))
  from[o] = text.length
  return { text: parts.join(''), from: from.subarray(0, o + 1), levels: decodedLevels.subarray(0, o) }
}

