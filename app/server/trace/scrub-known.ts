// The scrubber's known values and percent-decoding (scrub.ts): the needles a value the Worker holds is found by, a
// value a size cap cut short, and the decoded view with where each character came from and how deep it was encoded.

import { MARKER_SOURCE, touchesMarker } from './scrub-marker.ts'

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

/** What decoding `text` once, twice and three times makes of it, as the scan's decoded view would. */
function decodings(text: string): string[] {
  const out: string[] = []
  for (let d = percentDecoded(text); d !== null && out.length < MAX_DECODES; d = percentDecoded(d.text)) out.push(d.text)
  return out
}

/**
 * `value` percent-encoded as the decoded text reads it: decoding undoes only ASCII escapes, so each character past ASCII
 * stays as its UTF-8 bytes (`é` is `%C3%A9`), in upper and in lower case. None for an ASCII value. A lone surrogate,
 * which no encoder writes, stays as it is.
 */
function utf8Escaped(value: string): string[] {
  let upper = ''
  let lower = ''
  for (const ch of value) {
    const escaped = ch.length === 1 && (ch < '\u0080' || /[\ud800-\udfff]/.test(ch)) ? ch : encodeURIComponent(ch)
    upper += escaped
    lower += escaped === ch ? ch : escaped.toLowerCase()
  }
  return upper === value ? [] : [upper, lower]
}

/** `value` on its own in base64 and base64url, with and without padding. Inside a longer encoding it reads otherwise. */
function base64Forms(value: string): string[] {
  const encoded = btoa(Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(''))
  const forms = [encoded, encoded.replaceAll('/', '\\/'), encoded.replaceAll('+', '-').replaceAll('/', '_')]
  return forms.flatMap((f) => [f, f.replace(/=+$/, '')])
}

/**
 * `known` as the strings to find in the decoded text: each value raw, its UTF-8 escapes as decoding leaves them (unless
 * `utf8` is false), JSON-escaped one to three times, and with `+` for spaces (a form body).
 */
export function knownNeedles(known: readonly string[], utf8 = true): string[] {
  const needles = new Set<string>()
  for (const value of known) {
    if (typeof value !== 'string' || value.length < MIN_KNOWN_LENGTH) continue
    const decoded = percentDecoded(value)
    for (const form of [...(decoded === null ? [value] : [value, decoded.text]), ...(utf8 ? utf8Escaped(value) : [])]) {
      const forms = [form]
      // JSON in JSON in JSON is common in agent traces (a tool result quoting a request body), so three levels deep.
      let escaped = form
      for (let level = 1; level <= 3; level++) {
        escaped = JSON.stringify(escaped).slice(1, -1)
        forms.push(escaped, ...['\\/', '\\u002f', '\\u002F'].map((slash) => escaped.replaceAll('/', slash)))
      }
      // The value and its decoded text, each in every escaping, go at any length: a value holding `%40` may be an encoded
      // password, and its decoded text (`p%40ss12` is `p@ss12`) is the secret wherever it stands.
      for (const needle of forms.flatMap((f) => [f, f.replaceAll(' ', '+')])) if (!touchesMarker(needle)) needles.add(needle)
      // A literal `%XX` in a form is also decoded with the text around it, so each form also goes as the scan will read
      // it. Those readings hold the minimum: one decoded short (`%2541%2541%2541` read as `AAA`) would replace a word.
      for (const needle of forms.flatMap(decodings).flatMap((f) => [f, f.replaceAll(' ', '+')])) {
        if (needle.length >= MIN_KNOWN_LENGTH && !touchesMarker(needle)) needles.add(needle)
      }
    }
    for (const needle of base64Forms(value)) needles.add(needle)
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

/**
 * The needles as one Aho-Corasick automaton: a pass over a text finds every occurrence, overlapping ones too (a value
 * that repeats into itself, `...0j` then `jC20...`), in time linear in the text whatever the needles' lengths.
 */
export interface NeedleIndex {
  /** Per node: its children, by the character that leads to each. */
  next: Map<number, number>[]
  fail: number[]
  /** Per node: the length of the longest needle ending there, its own or one through its failure links; 0 with none. */
  longest: number[]
}

const step = (index: NeedleIndex, node: number, c: number): number => index.next[node]!.get(c) ?? -1

export function needleIndex(needles: readonly string[]): NeedleIndex {
  const index: NeedleIndex = { next: [new Map()], fail: [0], longest: [0] }
  for (const needle of needles) {
    let node = 0
    for (let i = 0; i < needle.length; i++) {
      let next = step(index, node, needle.charCodeAt(i))
      if (next === -1) {
        next = index.next.length
        index.next.push(new Map())
        index.fail.push(0)
        index.longest.push(0)
        index.next[node]!.set(needle.charCodeAt(i), next)
      }
      node = next
    }
    index.longest[node] = needle.length
  }
  // Breadth first, so a node's failure link (shallower) is final before the node is.
  const queue = [0]
  for (let q = 0; q < queue.length; q++) {
    const parent = queue[q]!
    for (const [c, node] of index.next[parent]!) {
      queue.push(node)
      if (parent !== 0) {
        let f = index.fail[parent]!
        while (f !== 0 && step(index, f, c) === -1) f = index.fail[f]!
        index.fail[node] = Math.max(0, step(index, f, c))
      }
      if (index.longest[node] === 0) index.longest[node] = index.longest[index.fail[node]!]!
    }
  }
  return index
}

const MARKER = new RegExp(MARKER_SOURCE, 'g')

/**
 * For each position of `text`, the furthest end of a needle that starts there or before it (0 with none). A needle
 * starting inside a marker is not one: a known value that is a marker's word (`credential`) would cut it up next time.
 * `needles` (a global pattern of them) finds the next one, so the text between them isn't stepped through.
 */
export function needleReach(text: string, index: NeedleIndex, needles: RegExp): Int32Array {
  const reach = new Int32Array(text.length)
  let node = 0
  let found = -1
  for (let i = 0; i < text.length; i++) {
    if (node === 0 && found < i) {
      needles.lastIndex = i
      found = needles.exec(text)?.index ?? text.length
      if (found === text.length) break
      i = found
    }
    const c = text.charCodeAt(i)
    let next = step(index, node, c)
    while (next === -1 && node !== 0) {
      node = index.fail[node]!
      next = step(index, node, c)
    }
    node = Math.max(0, next)
    // The longest needle ending here starts first; later ends are further, so each write only raises a start's reach.
    if (index.longest[node]! > 0) reach[i + 1 - index.longest[node]!] = i + 1
  }
  for (const m of text.matchAll(MARKER)) reach.fill(0, m.index + 1, m.index + m[0].length)
  for (let i = 1; i < text.length; i++) reach[i] = Math.max(reach[i]!, reach[i - 1]!)
  return reach
}

const WORD_CHAR = /[A-Za-z0-9_-]/

/** Each stretch of `text` inside a needle (`reach` from `needleReach`), with the rest of the word it ends in. */
export function knownWordSpans(text: string, reach: Int32Array): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = []
  for (let i = 0; i < text.length; i++) {
    if (reach[i]! <= i) continue
    const start = i
    while (i < text.length && reach[i]! > i) i++
    while (i < text.length && WORD_CHAR.test(text[i]!)) i++
    out.push({ start, end: i })
    i--
  }
  return out
}

/** `spans` in order and apart: by start, a hit before a known value it covers; overlapping spans join under the hit's kind. */
export function merged<S extends { start: number; end: number; kind: string }>(spans: S[]): S[] {
  spans.sort((a, b) => a.start - b.start || (a.kind === 'known' ? 1 : 0) - (b.kind === 'known' ? 1 : 0) || b.end - a.end)
  const out: S[] = []
  for (const h of spans) {
    const last = out.at(-1)
    if (last !== undefined && h.start < last.end) last.end = Math.max(last.end, h.end)
    else out.push({ ...h })
  }
  return out
}

const TRAILING_MARKER = new RegExp(`${MARKER_SOURCE}$`)
const PARTIAL_ESCAPE = /%[0-9A-Fa-f]?$/

/**
 * Where a known value cut short by a size cap starts: the earliest start of a suffix of `text` that is a prefix of a
 * needle and at least `MIN_KNOWN_LENGTH` long, or -1. A cap applied before the scrub leaves such a start at the very end,
 * and the exact-match scan can't see it. KMP over the last needle-length characters keeps it linear in the needles.
 */
export function cutKnownStart(text: string, needles: readonly CutNeedle[]): number {
  // A cut inside a `%XX` of the encoding leaves it undecoded: match up to it, and the hit takes it too. A cut inside a
  // `%XX` the value holds itself (`Abcdef%4`) ends in the value's own characters: matched to the end too.
  const ends = [text.length - (PARTIAL_ESCAPE.exec(text)?.[0].length ?? 0), text.length]
  let start = -1
  for (const { needle, fail } of needles) {
    for (const end of ends) {
      let k = 0
      for (let i = Math.max(0, end - needle.length); i < end; i++) {
        while (k > 0 && (k === needle.length || text[i] !== needle[k])) k = fail[k - 1]!
        if (text[i] === needle[k]) k++
      }
      if (k >= MIN_KNOWN_LENGTH && (start === -1 || end - k < start)) start = end - k
    }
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
    // The run up to the next `%` is copied whole.
    const percent = text.indexOf('%', i)
    const run = percent === -1 ? text.length : percent
    if (levels !== null) decodedLevels.set(levels.subarray(i, run), o)
    while (i < run) from[o++] = i++
    if (i + 2 < text.length) {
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
    if (i === text.length) break
    decodedLevels[o] = levelAt(levels, i)
    from[o++] = i
    i++
  }
  if (!any) return null
  parts.push(text.slice(plain))
  from[o] = text.length
  return { text: parts.join(''), from: from.subarray(0, o + 1), levels: decodedLevels.subarray(0, o) }
}

/** `text` decoded up to `MAX_DECODES` times: each layer (the text itself first) and where each decoded character came from. */
export function decodedLayers(text: string): { views: string[]; layers: Int32Array[]; levels: Levels } {
  const views = [text]
  const layers: Int32Array[] = []
  let levels: Levels = null
  for (let i = 0; i < MAX_DECODES; i++) {
    const decoded = percentDecoded(views.at(-1)!, levels)
    if (decoded === null) break
    layers.push(decoded.from)
    views.push(decoded.text)
    levels = decoded.levels
  }
  return { views, layers, levels }
}

/** Where position `p` of decoded layer `l` (0: the text itself) is in the last: the decoded character that holds it. */
export function inLastLayer(layers: readonly Int32Array[], l: number, p: number): number {
  for (const from of layers.slice(l)) {
    let lo = 0
    let hi = from.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (from[mid]! <= p) lo = mid
      else hi = mid - 1
    }
    p = lo
  }
  return p
}
