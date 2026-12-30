// The backstop that keeps credentials out of what a trace records. The exporter builds spans from typed fields and
// never reads credential headers (the first line of defence); this catches what still rides inside a model request or
// response, a tool argument or result, an error text or a request body. A hit becomes `[secret:<kind>]`.
//
// How a text is read:
//  - Percent-encoding is undone first (three times at most: an encoded value in an encoded URL in an encoded URL) on a copy that remembers
//    where each character came from: an encoded `=`, `&`, `:`, quote or line break would otherwise hide every name and
//    edge the patterns rely on. Hits are mapped back, so the bytes around a secret are kept exactly.
//  - One left-to-right pass of one combined pattern finds every hit. Leftmost wins, so a credential name that comes first
//    (`password=...`, `"Authorization": "..."`) claims its whole value before a pattern inside it could take a piece.
//  - Every pattern is anchored on something a secret carries (a vendor prefix, a credential name, the JWT header, a PEM
//    line), so ordinary text, ids, UUIDs, prices and URLs without secret parameters pass through untouched.
//
// Scrubbing twice is scrubbing once by construction, not by repeating passes:
//  - a marker is read as one token, so nothing matches inside it;
//  - the position right after a hit counts as a clean edge, as it will when a marker stands there, so a secret glued to
//    the one before it is found in the same pass;
//  - no value reader runs into a marker (`[` ends a bare value, and a value that is already a marker is left alone);
//  - what a match passes over before its hit (a credential name with its separator, `scheme://user:`) is read as text
//    of its own: what the next scrub rereads, once the hit is a marker, goes at once;
//  - a hit that ran over the start of something glued to it (a name, a URL scheme, a key block, a token) is followed by
//    that match too (`overrun`), as the next scrub reads it after the marker;
//  - the regions that decide `code` and `state` end at `[` and `]`, so a marker can split a region but never join two,
//    and a parameter counts by how its name ends, wherever the name starts: what a marker leaves of one reads the same.
// Never less than before: every known value goes with the rest of the word it ends in, whatever hit it falls in or
// across (`knownWords`), and scrub.differential.test.ts checks that every character the scrubber as it was before these
// rules replaced (scrub-baseline.ts) is replaced here. The exceptions are a few exact shapes that hold no secret (code
// that reads a value, a chat id, a cursor, a `uid:gid`), listed in scrub-names.test.ts, which glued texts don't form.
// Linear time: every lookbehind is bounded, every pattern that can scan far either succeeds (consuming what it scanned)
// or can only start where the character before it can't continue its body, the value readers read each character
// once, and a hit is reread from at most `OVERRUN_REACH` characters back and `TAIL` on.

import { cutKnownStart, decodedLayers, failureTable, inLastLayer, knownNeedles, knownWordSpans, levelAt, merged, needleIndex, needleReach } from './scrub-known.ts'
import type { CutNeedle, Levels, NeedleIndex } from './scrub-known.ts'
import { marker, markerAt, MARKER_SOURCE, MARKER_START } from './scrub-marker.ts'
import type { Kind } from './scrub-marker.ts'
import { credentialKind, isCodeOrState, JSON_BOUNDARY, jsonHasOAuth, normalizedName, oauthContext, ordinaryValue, QUERY_BOUNDARY, queryHasOAuth, softName, softSecret } from './scrub-names.ts'
import type { SoftName } from './scrub-names.ts'
import { escapeRe, JWT_HERE, source } from './scrub-patterns.ts'
import { AUTH_NEXT_LINE, AUTH_SCHEME, AUTH_STATUS, AUTH_WORD, AUTH_WORD_ONLY, bareEnd, cookieEnd, credentialShaped, lineEnd, MAX_PROSE_VALUE, readsCode, regionReader, stretchesBefore, stringEnd, truncatedPemEnd } from './scrub-read.ts'
import type { Stretch } from './scrub-read.ts'

/** Nested values deeper than this are replaced by a marker rather than walked. */
const MAX_DEPTH = 64
/** Objects, arrays and strings walked in one value; past it each is replaced by a marker rather than walked. */
const MAX_NODES = 200_000

interface Scanner {
  /** Finds the next hit, honouring each pattern's left edge. */
  main: RegExp
  /** The same pattern without left edges, tried only where a hit just ended: a marker will stand there next time. */
  afterHit: RegExp
  /** `afterHit` as a search: the next place it matches. */
  afterHitSearch: RegExp
  /** `afterHit` without the name alternative. */
  afterHitKeys: RegExp
  /** As `afterHit`, where the hit ran to the end of a known value inside a word. */
  afterKnown: RegExp
  /** The known values alone, matched in the text as written before any decoding; null with none. */
  known: RegExp | null
  /** The known values alone, without the word around them: whether a text holds one at all. */
  needles: RegExp | null
  /** The same, every occurrence: where a hit that stops inside one really ends. */
  index: NeedleIndex | null
  /** Each known-value needle with its KMP failure table, for a value a size cap cut short. */
  cutNeedles: readonly CutNeedle[]
}

// ---------- known values ----------

let cached: { key: string; scanner: Scanner } | undefined

function scannerFor(known: readonly string[]): Scanner {
  // Outside its types a call fails loud, never scrubbing without the values it was meant to catch.
  if (!Array.isArray(known)) throw new TypeError('the scrubber takes its known values as an array')
  const key = known.join('\u0000')
  if (cached?.key !== key) {
    const needles = knownNeedles(known)
    const needleSource = `(?:${needles.map(escapeRe).join('|')})`
    const written = knownNeedles(known, false)
    cached = {
      key,
      scanner: {
        main: new RegExp(source(needles, true), 'g'),
        afterHit: new RegExp(source(needles, false), 'y'),
        afterHitSearch: new RegExp(source(needles, false), 'g'),
        afterHitKeys: new RegExp(source(needles, false, false, false), 'y'),
        afterKnown: new RegExp(source(needles, false, true), 'y'),
        // A marker is matched to be skipped whole, as the scan reads it: a known value inside one is not there. Without
        // the UTF-8 escapes: the decoded scan finds those as they stand, and reads what is around them as it is.
        known: written.length > 0 ? new RegExp(`${MARKER_SOURCE}|(?:${written.map(escapeRe).join('|')})[A-Za-z0-9_-]*`, 'g') : null,
        needles: needles.length > 0 ? new RegExp(needleSource, 'g') : null,
        index: needles.length > 0 ? needleIndex(needles) : null,
        cutNeedles: needles.map((needle) => ({ needle, fail: failureTable(needle) })),
      },
    }
  }
  return cached.scanner
}

/** `hits` with the cut known value at `start..end` added: hits inside it go, one running into it reaches the end. */
function withCutHit(hits: Hit[], start: number, end: number): Hit[] {
  const out = hits.filter((h) => h.start < start)
  const last = out.at(-1)
  if (last !== undefined && last.end > start) out[out.length - 1] = { ...last, end }
  else out.push({ start, end, kind: 'known' })
  return out
}

// ---------- the scan ----------

interface Hit {
  start: number
  end: number
  kind: Kind
}

/** A match read: the hit it makes (if any) and where scanning goes on. `undefined` turns the match down. */
type Read = { hit?: Hit; end: number } | undefined

const hitOf = (start: number, end: number, kind: Kind): Read => ({ hit: { start, end, kind }, end })

function readName(text: string, levels: Levels, m: RegExpExecArray, contexts: Contexts): Read {
  const { name, close, sep } = m.groups as { name: string; close?: string; sep: string }
  const codeOrState = isCodeOrState(name)
  const kind: Kind | null = codeOrState ? 'oauth' : credentialKind(name)
  const soft = kind === null ? softName(name) : null
  if (kind === null && soft === null) return undefined
  const at = m.index + m[0].length
  // The level the field is written at: its `=` or `:`.
  const level = levelAt(levels, at - sep.length + sep.search(/[:=]/))
  const quotedKey = close !== undefined && close !== ']'
  const tight = !quotedKey && sep === '='
  if (codeOrState && !(quotedKey ? contexts.json(m.index, level) : tight && contexts.query(m.index, level))) return undefined

  let q = at
  while (text[q] === '\\') q++
  const quoted = (text[q] === '"' || text[q] === "'") && levelAt(levels, q) <= level
  const start = quoted ? q + 1 : at
  if (kind === null) return markerAt(text, start) ? undefined : readSoft(text, levels, start, quoted ? levelAt(levels, q) : level, soft!)
  const end = quoted ? stringEnd(text, start, text[q]!, q - at, levels, levelAt(levels, q)) : bareEnd(text, at, levels, level)
  // No value, or one already replaced: the scan goes on from the next character, which the first scrub also read.
  if (end === start || markerAt(text, start)) return undefined
  // Only a short value may be turned down (`MAX_PROSE_VALUE`).
  const short = end - start <= MAX_PROSE_VALUE
  if (kind === 'credential' && short && ordinaryValue(name, text.slice(start, end))) return undefined
  // An Authorization value is a scheme and a credential, in a header line, after `=` (a Java map, a form field) or bare
  // after a quoted name. Read before the prose check, which would take the scheme word and leave the credential.
  if (kind === 'bearer' && !quoted) {
    AUTH_NEXT_LINE.lastIndex = start
    if (AUTH_NEXT_LINE.test(text)) return hitOf(start, bareEnd(text, AUTH_NEXT_LINE.lastIndex, levels, level), kind)
    AUTH_SCHEME.lastIndex = start
    let credential = AUTH_SCHEME.test(text) ? AUTH_SCHEME.lastIndex - 1 : -1
    if (credential < 0) {
      AUTH_WORD.lastIndex = start
      const word = AUTH_WORD.exec(text)
      // After an unlisted word, prose ("required for all requests") is told from a credential by the next word alone.
      // A secret there (`ok Bearer <token>`) is the credential too, as the marker it becomes is on the next scrub, and
      // so is anything that starts as a marker does, whatever its word: no sentence holds one.
      const next = word?.[1]
      AUTH_STATUS.lastIndex = start
      const status = AUTH_STATUS.test(text)
      const shaped = next !== undefined && !status && (next.length >= 12 || credentialShaped(next, name))
      // A hit may start later in the word too (`ok Cookie<known value>`), or right after it, as a known value may start
      // with what ends one: its marker makes the word a credential on the next scrub. A word not shaped like one is short.
      // `mysql -p<password>` is a hit from the first word on, its marker in the next.
      const at = AUTH_WORD.lastIndex
      const holdsHit = (length: number): boolean =>
        Array.from({ length: length + 1 }, (_, i) => at + i).some((i) => contexts.hitAt(i)) || (next!.startsWith('-p') && contexts.hitAt(start))
      if (next !== undefined && (shaped || next.startsWith(MARKER_START) || holdsHit(next.length))) credential = at
      AUTH_WORD_ONLY.lastIndex = start
      if (word === null && AUTH_WORD_ONLY.test(text) && contexts.hitAt(AUTH_WORD_ONLY.lastIndex)) credential = AUTH_WORD_ONLY.lastIndex
    }
    if (credential >= 0) return hitOf(start, tight || quotedKey ? bareEnd(text, credential, levels, level) : lineEnd(text, start, levels, level), kind)
  }
  if (tight && !quoted && kind === 'cookie' && text.slice(start, end).includes('=')) return hitOf(start, cookieEnd(text, end, levels, level), kind)
  if (quoted || tight) return hitOf(start, end, kind)
  if (quotedKey) return /^(?:null|true|false)$/.test(text.slice(start, end)) ? undefined : hitOf(start, end, kind)
  // `name: value` or `name = value`: a header line, YAML, an INI file, or prose.
  const value = short ? text.slice(start, end) : null
  // A cookie header starts `name=value`. Decided on that first token, so turning a line down never costs the line.
  if (kind === 'cookie') return value === null || value.includes('=') ? hitOf(start, lineEnd(text, start, levels, level), kind) : undefined
  if (kind === 'credential' && value !== null && readsCode(value, text[end])) return undefined
  // No word of prose after `Authorization:` is this long.
  return value === null || credentialShaped(value, name) || (kind === 'bearer' && value.length >= 20) ? hitOf(start, end, kind) : undefined
}

// A soft name's value is its first unbroken run, quoted or not: a marker only ever shortens a run, so what is turned
// down stays turned down. As with the prose check, only a short one may be.
function readSoft(text: string, levels: Levels, start: number, level: number, soft: SoftName): Read {
  // Both turned down before the run is read, so a row of them costs nothing more: a path, and a JWT, which goes as one.
  if (!soft.paths && '/~.'.includes(text[start] ?? ' ')) return undefined
  JWT_HERE.lastIndex = start
  if (JWT_HERE.test(text)) return undefined
  const end = bareEnd(text, start, levels, level)
  const taken = end - start > MAX_PROSE_VALUE || softSecret(text.slice(start, end), soft)
  return taken ? hitOf(start, end, 'credential') : undefined
}

function readFlag(text: string, levels: Levels, flag: string, at: number): Read {
  const kind = credentialKind(flag)
  if (kind === null) return undefined
  let q = at
  while (text[q] === '\\') q++
  const quoted = text[q] === '"' || text[q] === "'"
  const level = levelAt(levels, at - 1)
  const start = quoted ? q + 1 : at
  const end = quoted ? stringEnd(text, start, text[q]!, q - at, levels, levelAt(levels, q)) : bareEnd(text, at, levels, level)
  if (end === start || markerAt(text, start)) return undefined
  // Bare, a word after a flag may be help text (`--password option`).
  if (!quoted && end - start <= MAX_PROSE_VALUE && !credentialShaped(text.slice(start, end), '')) return undefined
  return hitOf(start, end, kind)
}

interface Contexts {
  query: (i: number, level: number) => boolean
  json: (i: number, level: number) => boolean
  /** Whether a hit starts at `i`, or a marker stands there. */
  hitAt: (i: number) => boolean
}

function read(text: string, levels: Levels, m: RegExpExecArray, contexts: Contexts): Read {
  const g = m.groups!
  const start = m.index
  const end = start + m[0].length
  if (g.marker !== undefined) return { end }
  if (g.known !== undefined) return hitOf(start, end, 'known')
  if (g.pem !== undefined) {
    return hitOf(start, g.pemEnd !== undefined ? end : truncatedPemEnd(text, levels, start, text.indexOf('-----', start + 10) + 5), 'private_key')
  }
  if (g.jwt !== undefined) return hitOf(start, end, 'jwt')
  if (g.anthropic !== undefined) return hitOf(start, end, 'anthropic')
  if (g.apiKey !== undefined) return hitOf(start, end, 'api_key')
  if (g.oauthToken !== undefined) return hitOf(start, end, 'oauth')
  if (g.urlCredential !== undefined) {
    // The scheme and the user name hold no `:`, so the second one starts the password.
    const password = m[0].indexOf(':', m[0].indexOf(':') + 1) + 1
    return hitOf(start + password, end - 1, 'credential')
  }
  if (g.urlUser !== undefined) return hitOf(start + m[0].lastIndexOf('/') + 1, end - 1, 'credential')
  if (g.bareAuth !== undefined) return hitOf(start, end, 'bearer')
  if (g.cliUser !== undefined) return hitOf(end - g.cliValue!.length, end, 'credential')
  if (g.cliFlag !== undefined) return readFlag(text, levels, g.flag!, end)
  if (g.mysql !== undefined) return hitOf(end - g.mysqlValue!.length, end, 'credential')
  return readName(text, levels, m, contexts)
}

/** How far the known values in `text` reach (`needleReach`); null with none in it. */
const knownReach = (text: string, scanner: Scanner): Int32Array | null =>
  scanner.index !== null && text.search(scanner.needles!) !== -1 ? needleReach(text, scanner.index, scanner.needles!) : null

// Where a hit really ends: past a known value it stops inside (a truncated key read to a quote in one), whose tail no
// scrub would take again. Every occurrence, overlapping ones too, is found in one pass over the text.
function knownEnds(reach: Int32Array | null): { endOf: (end: number) => number; isKnownEnd: (end: number) => boolean } {
  return {
    endOf: (end) => {
      while (reach !== null && end > 0 && reach[end - 1]! > end) end = reach[end - 1]!
      return end
    },
    // The end of a known value that starts before it (after `endOf`, no value runs on past it).
    isKnownEnd: (end) => reach !== null && end > 0 && reach[end - 1] === end,
  }
}

const WORD = /[A-Za-z0-9_-]*/y
// How far a value that starts in a stretch read as text of its own (what a key block with no END line swallowed, what a
// URL credential passed over) may run past it: stretches in a row cost no more than this each.
const TAIL = 256
// How far back from a hit's end a match that reads past it is looked for: a name with its separator, a bare
// `Authorization: Bearer <token>`, or a cookie or `-u` line read to its end from a sentence or two back, fits.
const OVERRUN_REACH = 256
const SEP_CHAR = ' \t+'
const CLOSE_CHAR = '"\'\\]'
// Looked up by code: a dense text asks this for hundreds of thousands of characters, too many for a pattern each.
const charTable = (char: RegExp): boolean[] => Array.from({ length: 128 }, (_, c) => char.test(String.fromCharCode(c)))
const NAME_CHAR = charTable(/[A-Za-z0-9_.-]/)
const SCHEME_CHAR = charTable(/[A-Za-z0-9+.-]/)

/**
 * A match that starts inside the hit at `start..end` and reads past its end: the hit ran over the start of something
 * glued to it. A credential name or URL scheme at its end (`state=xyzset-cookie: sid=...`, `...0123postgres://u:pw@`),
 * a known value ending in a name and separator (`xxxxxxxx-token: `), or an auth scheme word (`eyJ....bearer <token>`).
 */
function overrun(text: string, levels: Levels, scanner: Scanner, contexts: Contexts, hit: Hit, inner: boolean): RegExpExecArray | null {
  const { start, end } = hit
  const back = (from: number, chars: string, limit: number): number => {
    let q = from
    while (q > start && from - q < limit && chars.includes(text[q - 1]!)) q--
    return q
  }
  // Where a name would end: before a separator (and a closing quote) that ends at the hit's end, or at its end.
  let q = back(end, SEP_CHAR, 8)
  if (q > start && (text[q - 1] === ':' || text[q - 1] === '=')) q = back(back(back(q - 1, SEP_CHAR, 8), CLOSE_CHAR, 1), '\\', 3)
  else q = end
  const runStart = (from: number, char: readonly boolean[]): number => {
    let p = from
    while (p > start && from - p < 64 && char[text.charCodeAt(p - 1)] === true) p--
    while (p < from && !/[A-Za-z-]/.test(text[p]!)) p++
    return p
  }
  const candidates = [runStart(q, NAME_CHAR), runStart(end, SCHEME_CHAR)]
  for (const word of ['bearer', 'basic']) if (end - word.length >= start && text.slice(end - word.length, end).toLowerCase() === word) candidates.push(end - word.length)
  // A key block in it (a cookie's line holding one), its own start (a value read as a flag, `state=--user=...`), and
  // anything starting near its end: a token, a name whose separator is inside the hit.
  const block = text.slice(start, end).indexOf('-----BEGIN')
  if (block !== -1) candidates.push(start + block)
  candidates.push(start)
  // Of the matches that read past the end, the one whose own hit starts first. What lies between the end and that hit
  // is read next as text of its own, so a match whose hit starts later is still found from there (a name read from
  // inside the hit whose value comes after, `...AKIA...sk-proj-...set-cookie: sid=`), but one whose hit starts sooner
  // would be passed over, its tail left behind (the `sk-proj-` key that name ran over).
  let best: RegExpExecArray | null = null
  let bestStart = Infinity
  // Whether `m` was taken as the best so far.
  const consider = (m: RegExpExecArray): boolean => {
    // A hit starts no sooner than its match, and a name's after its separator.
    if ((m.groups!.name !== undefined ? m.index + m[0].length : m.index) >= bestStart) return false
    const h = read(text, levels, m, contexts)?.hit
    if (h === undefined || h.end <= end || h.start >= bestStart) return false
    // A JWT's payload starts with `eyJ` too: read alone, it takes the `.` after the token as an empty last segment. Not
    // after a JWT that started at or inside an earlier hit (`inner`): what ran over its header leaves the payload where
    // a scan reads one from (`xoxb-UeyJ....eyJ....done.`, a known value's word tail then `eyJ....eyJ....done.`).
    if (!inner && hit.kind === 'jwt' && m.groups!.jwt !== undefined && /^\.+$/.test(text.slice(end, h.end))) return false
    best = m
    bestStart = h.start
    return true
  }
  const near = Math.max(start, end - OVERRUN_REACH)
  for (const p of [...new Set(candidates)].filter((c) => c < near).sort((a, b) => a - b)) {
    scanner.afterHit.lastIndex = p
    const m = scanner.afterHit.exec(text)
    if (m !== null) consider(m)
  }
  // Then every start near the end, in order: one search finds the next start any pattern matches at, as trying each in
  // turn would, without a call per character. It stops at the next match at the latest, so the searches stay linear. A
  // hit starts no sooner than its match, so none past the best hit's start can start sooner.
  for (let p = near; p < Math.min(end, bestStart); ) {
    scanner.afterHitSearch.lastIndex = p
    const m = scanner.afterHitSearch.exec(text)
    if (m === null || m.index >= end || m.index >= bestStart) break
    const taken = consider(m)
    p = m.index + 1
    if (m.groups!.name === undefined) continue
    // A name taken, read again from inside its run, ends at the same separator and reads the same value: only another
    // pattern starting there may read past sooner (`...AKIA...sk-proj-...set-cookie: `), so only those are tried, then
    // the search goes on past the name. A name not taken is no guide to the names inside it (`ghp_...pass=` is no
    // credential, its tail `pass` is; `page_token` is a cursor, `_token` isn't): the search goes on from the next
    // character, which stays linear since every start lies within the reach before the hit's end.
    if (!taken) continue
    const after = m.index + m[0].length
    for (; p < Math.min(after, end, bestStart); p++) {
      scanner.afterHitKeys.lastIndex = p
      const k = scanner.afterHitKeys.exec(text)
      if (k !== null) consider(k)
    }
  }
  return best
}

/**
 * The hits in `text` from `from`, of matches that start before `until` (a value may run on past it). With `stretches`,
 * those of matches that start in one of them, in order. `inBlocks`: also those that end inside a key block's own hit.
 */
function scanHits(text: string, levels: Levels, scanner: Scanner, from = 0, edgeAtStart = false, until = Infinity, markedAt: (i: number) => boolean = () => false, stretches: readonly Stretch[] = [], reach = knownReach(text, scanner), inBlocks = false): Hit[] {
  const hits: Hit[] = []
  const longest = scanner.cutNeedles[0]?.needle.length ?? 0
  // Whether a hit starts at `i`, or a marker stands there. Without `names`, a name's match doesn't count: reading one may
  // ask for its region's context, which is what asks this.
  const hitAt = (i: number, names: boolean): boolean => {
    if (markedAt(i)) return true
    // A known value cut short at the end of the text is a hit too (`spansOf` takes it after the scan).
    if (text.length - i <= longest + 2 && cutKnownStart(text.slice(i), scanner.cutNeedles) === 0) return true
    scanner.afterHit.lastIndex = i
    const m = scanner.afterHit.exec(text)
    if (m === null) return false
    if (m.groups!.marker !== undefined) return true
    return (names || m.groups!.name === undefined) && read(text, levels, m, contexts)?.hit !== undefined
  }
  const contexts: Contexts = {
    query: regionReader(text, levels, QUERY_BOUNDARY, (region, at) => queryHasOAuth(region, (i) => hitAt(at + i, false))),
    json: regionReader(text, levels, JSON_BOUNDARY, jsonHasOAuth),
    hitAt: (i) => hitAt(i, true),
  }
  const { endOf, isKnownEnd } = knownEnds(reach)
  let pos = from
  let stretch = 0
  let stretchFrom = from
  if (stretches.length > 0) until = 0
  let afterHit = edgeAtStart ? from : -1
  // The main pattern's next match from `pos`, kept while `pos` has not passed it: the same match is next from anywhere
  // before it, so the word tails below cost no second scan.
  let ahead: RegExpExecArray | null | undefined
  const next = (): RegExpExecArray | null => {
    if (ahead === undefined || (ahead !== null && ahead.index < pos)) {
      scanner.main.lastIndex = pos
      ahead = scanner.main.exec(text)
    }
    return ahead
  }
  // Set where a hit ran to the end of a known value: like a known hit, it takes the rest of the word, up to where
  // another hit may start (`...-Bearer x`, `...-----BEGIN`).
  let inWord = false
  let wordFrom = -1
  let wordEnd = -1
  // A match found inside the last hit that reads past it (`overrun`), read next, and where that hit ended.
  let pending: RegExpExecArray | null = null
  let overran = -1
  while (pos < text.length) {
    let m: RegExpExecArray | null = pending
    const from = m === null ? -1 : overran
    pending = null
    // Whether the match starts where a hit ended, or inside one (an overrun): not where a scan from a clean edge starts.
    let inner = from !== -1
    if (m === null && pos === afterHit) {
      const after = inWord ? scanner.afterKnown : scanner.afterHit
      after.lastIndex = pos
      m = after.exec(text)
      inner = m !== null
      if (inWord && (m === null || read(text, levels, m, contexts)?.hit === undefined)) {
        // A word's end is the same from anywhere inside it: read once per word, or a run of known values glued into one
        // long word rereads the rest of it after each.
        if (pos < wordFrom || pos > wordEnd) {
          WORD.lastIndex = wordFrom = pos
          WORD.test(text)
          wordEnd = WORD.lastIndex
        }
        const word = Math.min(wordEnd, next()?.index ?? text.length)
        const end = endOf(word)
        inWord = end > word && isKnownEnd(end)
        hits.at(-1)!.end = pos = afterHit = end
        continue
      }
      inWord = false
    }
    if (m === null) {
      m = next()
      if (m === null) break
    }
    // On to the stretch the match is in or before; one found inside the last hit (`overrun`) may start in the next.
    while (m.index >= until && stretch < stretches.length) ({ from: stretchFrom, until } = stretches[stretch++]!)
    if (m.index >= until) break
    if (m.index < stretchFrom) {
      pos = Math.max(pos, stretchFrom)
      continue
    }
    const found = read(text, levels, m, contexts)
    if (found === undefined) {
      pos = m.index + 1
      continue
    }
    // What a match passes over before its hit is read now as text of its own: a credential name with its quote and
    // separator (a key glued into it, `sk-xoxb-Authorization`), or `scheme://user:` (`Basic+word+https://u:pw@` in a form
    // body). Once the hit is a marker the next scrub reads them.
    // After an overrun, what lies between the hit it ran past and its own hit is read as the next scrub will, after a
    // marker.
    // A few characters before each read stay in view, for an escape's left edge (`\nxoxb-...`).
    const passed = found.hit?.start ?? m.index
    const readPassed = (at: number, edgeAtStart: boolean, tail = 0): void => {
      const ctx = Math.max(0, at - 6)
      const to = Math.min(text.length, passed + tail)
      if (at >= passed) return
      for (const h of scanHits(text.slice(ctx, to), levels?.subarray(ctx, to) ?? null, scanner, at - ctx, edgeAtStart, tail === 0 ? Infinity : passed - ctx, (i) => markedAt(ctx + i))) {
        hits.push({ start: ctx + h.start, end: ctx + h.end, kind: h.kind })
      }
    }
    // A name's own start was already tried by every pattern (the name comes last), so its read starts one character on,
    // as the next scrub's does once it turns the name down, and ends at its value. Past `scheme://user:`, a value
    // starting after its first character may also run on (`f+-u+s://:a@`: the flag's value holds the URL).
    if (from === -1) {
      if (m.groups!.name !== undefined) readPassed(m.index + 1, false)
      else {
        readPassed(m.index, true)
        readPassed(m.index + 1, false, TAIL)
      }
    }
    else {
      // A value that starts there may run on into the overrun's own hit (`AKIA...-u+s://:a@`: the flag's value holds the
      // URL). The overrun started inside the hit before, so this stretch never holds it again.
      readPassed(Math.min(from, passed), true, TAIL)
      // A match that started inside the hit it ran past may hold the start of another (`...ghp_ya29.<token>set-cookie=`).
      readPassed(m.index + 1, false)
    }
    const hitEnd = found.hit === undefined ? -1 : endOf(found.hit.end)
    inWord = found.hit !== undefined && isKnownEnd(hitEnd)
    if (found.hit !== undefined) hits.push({ ...found.hit, end: hitEnd })
    // A block with no END line is read wide, over what follows its key; that is read too, as the text it is: a name in
    // it whose value runs on past where the block stops (by at most `TAIL`, so blocks in a row cost no more than
    // that each). It holds no other block's start, so this goes one level deep. What ends inside the block is hidden with
    // it, so unless `inBlocks` asks for it, only where a hit can run past its end is read again.
    if (m.groups!.pem !== undefined && m.groups!.pemEnd === undefined && found.hit !== undefined && (until === Infinity || stretches.length > 0)) {
      const body = text.indexOf('-----', m.index + 10) + 5
      const to = Math.min(text.length, found.hit.end + TAIL)
      const [within, withinLevels, blockEnd] = [text.slice(body, to), levels?.subarray(body, to) ?? null, found.hit.end - body]
      const last = inBlocks ? [] : stretchesBefore(within, withinLevels, [{ start: blockEnd, end: blockEnd }])
      for (const h of scanHits(within, withinLevels, scanner, 0, false, blockEnd, (i) => markedAt(body + i), last)) {
        hits.push({ start: body + h.start, end: body + h.end, kind: h.kind })
      }
    }
    pos = Math.max(found.end, hitEnd)
    if (found.hit !== undefined) {
      afterHit = pos
      pending = overrun(text, levels, scanner, contexts, { ...found.hit, end: hitEnd }, inner)
      overran = hitEnd
      if (pending !== null) inWord = false
    }
  }
  return hits
}

/**
 * Every known value in the text, with the rest of the word it ends in, whatever hit it falls in or across: a hit's
 * reading never leaves a part of one (the separator a name took, `...token: "` then a value starting with `"`).
 */
const knownWords = (text: string, reach: Int32Array | null): Hit[] =>
  reach === null ? [] : knownWordSpans(text, reach).map((s) => ({ ...s, kind: 'known' }))

/**
 * The hits in `text`, read in its decoded view and mapped back, a known value cut short at its end included. `marked`:
 * where a marker will stand that the scan doesn't see, read as a marker by every rule that asks what follows a word.
 * `values`: only the hits that may run into one of these spans, in order and apart, are asked for, inside a key block too.
 */
function textHits(text: string, scanner: Scanner, marked: readonly number[], values?: readonly Hit[]): Hit[] {
  const { views, layers, levels } = decodedLayers(text)
  const view = views.at(-1)!
  const markedInView = new Set(marked.map((p) => inLastLayer(layers, 0, p)))
  const inView = values?.map((v) => ({ start: inLastLayer(layers, 0, v.start), end: inLastLayer(layers, 0, v.end) }))
  const reach = knownReach(view, scanner)
  const stretches = inView === undefined ? [] : stretchesBefore(view, levels, inView)
  let hits = [...scanHits(view, levels, scanner, 0, false, Infinity, (i) => markedInView.has(i), stretches, reach, values !== undefined), ...knownWords(view, reach)]
  // A value cut short is looked for in every layer: one holding `%XX` reads shorter once decoded with the text around
  // it (`Ab%41%42` is `AbAB`), so 8 of its own characters can read as fewer in the last.
  let cut = -1
  views.forEach((v, l) => {
    const at = cutKnownStart(v, scanner.cutNeedles)
    if (at !== -1) cut = Math.min(cut === -1 ? Infinity : cut, inLastLayer(layers, l, at))
  })
  if (cut !== -1) hits = withCutHit(hits, cut, view.length)
  for (let l = layers.length - 1; l >= 0; l--) {
    const from = layers[l]!
    hits = hits.map((h) => ({ start: from[h.start]!, end: from[h.end]!, kind: h.kind }))
  }
  return hits
}

function spansOf(written: string, scanner: Scanner): Hit[] {
  // Decoding can eat a known value's first characters (`%0c` then `cGst...` decodes to a form feed then `Gst...`), so
  // known values go from the text as written first, one cut short at the end too (or a shorter value matching its start
  // leaves the rest, a lone `\` of a split escape). Without a `%` the decoded scan below sees the same text.
  let pre: Hit[] = []
  if (scanner.known !== null && written.includes('%')) {
    pre = [...written.matchAll(scanner.known)]
      .filter((m) => !markerAt(m[0], 0))
      .map((m): Hit => ({ start: m.index, end: m.index + m[0].length, kind: 'known' }))
    // Only where a match here runs into it: a cut start alone is left to the decoded scan, which still reads a secret
    // glued in front of it (`ghp_...` then a known value's start) whole.
    const cut = cutKnownStart(written, scanner.cutNeedles)
    if (cut !== -1 && pre.some((h) => h.end > cut)) pre = withCutHit(pre, cut, written.length)
  }
  if (pre.length === 0) return inWritten(pre, textHits(written, scanner, []))
  // The scan reads a marker where each of those values stood, so a secret glued in front of one reads short of the
  // length or digit its pattern asks for (`Bearer PREFIXhunter2hunter2` reads as a bearer token whole). What a hit takes
  // in front of a value, read as written in its line or in the whole text (a secret may start on an earlier line), goes
  // too, and the scan reads a marker where that hit starts.
  const raw: Hit[] = []
  for (let k = 0, end = 0; k < pre.length; k++) {
    if (pre[k]!.start < end) continue
    const start = pre[k]!.start === 0 ? 0 : written.lastIndexOf('\n', pre[k]!.start - 1) + 1
    end = written.indexOf('\n', pre[k]!.end) + 1 || written.length
    for (const h of textHits(written.slice(start, end), scanner, [], [])) raw.push({ start: h.start + start, end: h.end + start, kind: h.kind })
  }
  if (written.includes('\n')) for (const h of textHits(written, scanner, [], pre)) raw.push(h)
  // Both in order, each value found once: `pre` is in order and apart.
  const heads: Hit[] = []
  const marked: number[] = []
  let j = 0
  let saved = 0
  for (const h of raw.sort((a, b) => a.start - b.start)) {
    for (; j < pre.length && pre[j]!.end <= h.start; j++) saved += pre[j]!.end - pre[j]!.start - marker(pre[j]!.kind).length
    // The first value starting inside the hit, past the one the hit starts in, if any.
    const p = pre[pre[j] !== undefined && pre[j]!.start <= h.start ? j + 1 : j]
    if (p === undefined || p.start >= h.end) continue
    // Into the value by one character, so the two join as one marker.
    heads.push({ start: h.start, end: p.start + 1, kind: h.kind })
    // Where the head starts in the text the scan reads: inside a marker, at that marker.
    marked.push(pre[j] !== undefined && pre[j]!.start <= h.start ? pre[j]!.start - saved : h.start - saved)
  }
  // A match's word tail may hold the start of another value (`p%C3%A4...-secret` then `pässwörd-secret`), which the
  // matching, resuming past it, misses: every one goes too, overlapping ones included.
  return merged([...inWritten(pre, textHits(render(written, pre), scanner, marked)), ...heads, ...knownWords(written, knownReach(written, scanner))])
}

/**
 * `hits` of `render(written, pre)` as spans of `written`, with `pre`: a hit that covers a marker covers what the marker
 * replaced. Rendering `written` with them gives what rendering the markers' text with `hits` gives.
 */
function inWritten(pre: readonly Hit[], hits: readonly Hit[]): Hit[] {
  // Where each marker starts in the markers' text: written minus what the markers before it saved.
  const starts: number[] = []
  let saved = 0
  for (const p of pre) {
    starts.push(p.start - saved)
    saved += p.end - p.start - marker(p.kind).length
  }
  const at = (t: number, isEnd: boolean): number => {
    let lo = 0
    let hi = pre.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (starts[mid]! <= t) lo = mid + 1
      else hi = mid
    }
    if (lo === 0) return t
    const i = lo - 1
    const p = pre[i]!
    const markerEnd = starts[i]! + marker(p.kind).length
    // Inside a marker: the hit takes all of what it replaced.
    if (t < markerEnd) return isEnd && t > starts[i]! ? p.end : p.start
    return p.end + (t - markerEnd)
  }
  return merged([...hits.map((h) => ({ start: at(h.start, false), end: at(h.end, true), kind: h.kind })), ...pre])
}

/** `text` with each hit, in order and apart, replaced by its marker. */
const render = (text: string, hits: readonly Hit[]): string =>
  hits.map((h, i) => text.slice(i === 0 ? 0 : hits[i - 1]!.end, h.start) + marker(h.kind)).join('') + text.slice(hits.at(-1)?.end ?? 0)

const textOnly = (text: string): string => {
  if (typeof text !== 'string') throw new TypeError(`the scrubber takes a string, not ${typeof text}`)
  return text
}

/**
 * `text` with every credential replaced by `[secret:<kind>]`; `known` is the exact secret values the Worker holds. A
 * text that is not a string, or known values that are not an array, throw: `scrubDeep` takes any value.
 */
export function scrubSecrets(text: string, known: readonly string[]): string {
  return render(textOnly(text), spansOf(text, scannerFor(known)))
}

/** Where `scrubSecrets` puts each marker: the spans of `text` it replaces, in order and apart. */
export function secretSpans(text: string, known: readonly string[]): readonly { start: number; end: number; kind: string }[] {
  return spansOf(textOnly(text), scannerFor(known))
}

// ---------- values ----------

/** The kind of a header named by a value (a pair's first item, an entry's `name`): a name, not free text that mentions one. */
const headerKind = (name: unknown): Kind | null =>
  typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? credentialKind(name) : null

/** A soft name's field: a string that looks like a secret, or a list holding one. Anything else is walked. */
const softHit = (name: unknown, value: unknown): boolean => {
  const soft = typeof name === 'string' ? softName(name) : null
  if (soft === null) return false
  const items: readonly unknown[] = Array.isArray(value) ? value : [value]
  // One holding a space is a sentence, one holding a marker was read around an earlier hit: both are walked.
  return items.some((v) => typeof v === 'string' && (soft.paths || !'/~.'.includes(v[0] ?? ' ')) && !/\s/.test(v) && !v.includes(MARKER_START) && softSecret(v, soft))
}

/** The kind of the argument after a flag in an argument list (`["--token", "..."]`). */
const flagKind = (flag: unknown): Kind | null =>
  typeof flag === 'string' && /^--[A-Za-z][A-Za-z0-9-]{0,63}$/.test(flag) ? credentialKind(flag) : null

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && !('toJSON' in v)

/** A credential field's value, replaced whole. Nothing to hide in an empty, null or boolean one. */
const redacted = (value: unknown, kind: Kind): unknown =>
  value === undefined || value === null || value === '' || typeof value === 'boolean' ? value : marker(kind)

class Walker {
  private readonly done = new Map<object, unknown>()
  private readonly open = new Set<object>()
  private nodes = 0
  private readonly scanner: Scanner

  constructor(scanner: Scanner) {
    this.scanner = scanner
  }

  walk(value: unknown, depth: number): unknown {
    if (typeof value === 'string') return ++this.nodes > MAX_NODES ? '[too large]' : render(value, spansOf(value, this.scanner))
    // JSON.stringify throws on a bigint: it goes as its digits, scrubbed like any text (a known value may be all digits).
    if (typeof value === 'bigint') return this.walk(String(value), depth)
    if (typeof value !== 'object' || value === null) return value
    if (this.open.has(value)) return '[circular]'
    // A value reached twice (a shared object, not a cycle) is walked once.
    if (this.done.has(value)) return this.done.get(value)
    if (++this.nodes > MAX_NODES) return '[too large]'
    if (depth >= MAX_DEPTH) return '[too deep]'
    this.open.add(value)
    try {
      const out = this.normalized(value, depth)
      this.done.set(value, out)
      return out
    } finally {
      this.open.delete(value)
    }
  }

  // What JSON.stringify would write, walked: `toJSON` first (a URL is its href, a Date its ISO string), a boxed primitive
  // as itself, and any other object, a class instance or an Error included, as its own enumerable fields.
  private normalized(value: object, depth: number): unknown {
    const toJSON = (value as { toJSON?: unknown }).toJSON
    if (typeof toJSON === 'function') {
      const json: unknown = toJSON.call(value, '')
      if (json !== value) return this.walk(json, depth + 1)
    } else if (value instanceof String || value instanceof Number || value instanceof Boolean) {
      return this.walk(value.valueOf(), depth + 1)
    }
    if (Array.isArray(value)) return this.items(value, depth)
    return this.fields(value as Record<string, unknown>, depth)
  }

  // A header list as pairs (`[["authorization", "Bearer ..."]]`): the second item of a pair named like a credential.
  private items(list: readonly unknown[], depth: number): unknown[] {
    const pairKind = list.length === 2 ? headerKind(list[0]) : null
    const out: unknown[] = new Array(list.length)
    for (let i = 0; i < list.length; i++) {
      const item = list[i]
      const kind = i === 1 && pairKind !== null ? pairKind : typeof item === 'string' && !item.startsWith('-') ? flagKind(list[i - 1]) : null
      if (kind !== null) out[i] = redacted(item, kind)
      else out[i] = i === 1 && list.length === 2 && softHit(list[0], item) ? marker('credential') : this.walk(item, depth + 1)
    }
    return out
  }

  private fields(record: Record<string, unknown>, depth: number): Record<string, unknown> {
    const entries = Object.keys(record).map((key) => [key, record[key]] as const)
    const oauth = oauthContext(entries, false)
    // A `{name, value}` or `{key, value}` header entry: the value of one named like a credential.
    let valueKind: Kind | null = null
    let valueName: unknown
    for (const [key, v] of entries) {
      if (key !== 'name' && key !== 'key') continue
      valueKind ??= headerKind(v)
      if (typeof v === 'string' && softName(v) !== null) valueName = v
    }
    // `fromEntries` defines own properties, so a `__proto__` key stays data instead of changing the prototype.
    return Object.fromEntries(
      entries.map(([key, v]) => {
        const kind = key === 'value' && valueKind !== null ? valueKind : (credentialKind(key) ?? (oauth && isCodeOrState(key) ? 'oauth' : null))
        const ordinary = kind === 'credential' && (typeof v === 'string' || typeof v === 'number') && ordinaryValue(key, String(v))
        if (kind !== null && !ordinary) return [key, redacted(v, kind)]
        if (softHit(key === 'value' ? valueName : key, v)) return [key, marker('credential')]
        // `{ api: { key } }`: `key` alone is too ordinary a name.
        const apiKey = normalizedName(key) === 'api' && isPlainRecord(v) && typeof v.key === 'string'
        return [key, this.walk(apiKey ? { ...v, key: redacted(v.key, 'credential') } : v, depth + 1)]
      }),
    )
  }
}

/**
 * `value` as JSON.stringify would see it, with every string scrubbed (see `scrubSecrets`) and every field named like a
 * credential replaced whole; keys are kept. A bigint, which JSON.stringify can't write, goes as its digits, scrubbed as
 * text. A cycle, a nesting past the depth limit or a value past the size limit
 * becomes a marker string, and a value that throws when read (a getter, a proxy, a `toJSON`) becomes `[unreadable]`
 * whole: a trace never fails the request it describes.
 */
export function scrubDeep(value: unknown, known: readonly string[]): unknown {
  try {
    return new Walker(scannerFor(known)).walk(value, 0)
  } catch {
    // A throwing getter, proxy or `toJSON` inside the value. Dropping the whole value is the only answer that can't leak it.
    return '[unreadable]'
  }
}
