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
//  - the regions that decide `code` and `state` end at `[` and `]`, so a marker can split a region but never join two:
//    a context can only shrink, and a value left alone once is left alone again.
// Linear time: every lookbehind is bounded, every pattern that can scan far either succeeds (consuming what it scanned)
// or can only start where the character before it can't continue its body, and the value readers read each character
// once.

type Kind = 'known' | 'private_key' | 'jwt' | 'anthropic' | 'api_key' | 'oauth' | 'bearer' | 'cookie' | 'credential'

const marker = (kind: Kind): string => `[secret:${kind}]`
const MARKER_START = '[secret:'

/** Values the Worker holds shorter than this are ignored: they would eat ordinary words. */
const MIN_KNOWN_LENGTH = 8
/** Nested values deeper than this are replaced by a marker rather than walked. */
const MAX_DEPTH = 64
/** Objects, arrays and strings walked in one value; past it each is replaced by a marker rather than walked. */
const MAX_NODES = 200_000
/** Percent-encoding undone at most this many times: an encoded value in a redirect URL inside a redirect URL. */
const MAX_DECODES = 3

// ---------- credential names ----------

const norm = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '')

const OAUTH_NAMES = new Set(['accesstoken', 'refreshtoken', 'idtoken', 'clientsecret', 'codeverifier'])
// Names that end like a credential but hold a page cursor. `max_tokens`, `input_tokens`, `tokens_used` and
// `token_count` never reach the list below: they don't end in a credential word.
const CURSOR_NAMES = new Set(['pagetoken', 'nextpagetoken', 'prevpagetoken', 'previouspagetoken', 'nexttoken', 'continuationtoken', 'synctoken'])
const CREDENTIAL_END =
  /(?:token|secret|password|passwd|passphrase|credentials?|apikey|privatekey|secretkey|secretaccesskey|signingkey|encryptionkey|masterkey|sessionkey|sessionid|sessid)$/

/** The kind of secret a field or parameter with this name holds, in any case and in snake, kebab or camel case. */
function credentialKind(name: string): Kind | null {
  const n = norm(name)
  if (OAUTH_NAMES.has(n)) return 'oauth'
  if (n.endsWith('authorization')) return 'bearer'
  if (/cookies?$/.test(n)) return 'cookie'
  if (CURSOR_NAMES.has(n)) return null
  return n === 'pass' || CREDENTIAL_END.test(n) ? 'credential' : null
}

// `code` and `state` are also an order's discount code, an error code and a US state, so their values go only in an
// OAuth context: a sibling only OAuth uses (`redirect_uri`, `client_id`, `grant_type`, a PKCE field...), an authorize,
// callback or token path before the query, or `code` and `state` together with a code that looks random: letters and
// digits, and 16 characters or a symbol, as an OAuth code always has (`4/0Af...`) and `?code=SUMMERSALE10&state=open`
// doesn't. The context is the one query string or form body, or the one JSON object
// (in text, the stretch between braces), that holds the name.
const OAUTH_SIGNS = new Set(['redirecturi', 'clientid', 'granttype', 'codechallenge', 'responsetype', ...OAUTH_NAMES])
const isCodeOrState = (name: string): boolean => {
  const n = norm(name)
  return n === 'code' || n === 'state'
}
const looksRandom = (v: string): boolean =>
  v.length >= 8 && /[A-Za-z]/.test(v) && /[0-9]/.test(v) && !/\s/.test(v) && (v.length >= 16 || /[^A-Za-z0-9]/.test(v))

function oauthContext(names: Iterable<readonly [name: string, value: unknown]>): boolean {
  let code: unknown
  let state = false
  for (const [name, value] of names) {
    const n = norm(name)
    if (OAUTH_SIGNS.has(n)) return true
    if (n === 'code') code = value
    if (n === 'state') state = true
  }
  return state && typeof code === 'string' && looksRandom(code)
}

const QUERY_PARAM = /(?:^|[?&;#])([A-Za-z_][A-Za-z0-9_.-]{0,63})=([^&#]*)/g
const OAUTH_PATH = /\/(?:oauth2?|authorize|callback|token)(?=[/?#]|$)/i
const queryHasOAuth = (region: string): boolean =>
  OAUTH_PATH.test(region) || oauthContext([...region.matchAll(QUERY_PARAM)].map((m) => [m[1]!, m[2]] as const))

const JSON_KEY = /\\*["']([A-Za-z_][A-Za-z0-9_.-]{0,63})\\*["'][ \t]*:[ \t]*(?:\\*["']([^"'\\]*))?/g
const jsonHasOAuth = (region: string): boolean => oauthContext([...region.matchAll(JSON_KEY)].map((m) => [m[1]!, m[2]] as const))

const QUERY_BOUNDARY = ' \t\r\n\f\v"\'<>{}[]\\`|^'
const JSON_BOUNDARY = '{}[]'

/**
 * Whether the region around `i` passes `test`. A region ends at a boundary character encoded no deeper than `level` (an
 * encoded brace inside a value is data, not the end of its object). The last region of each level is kept, so a
 * left-to-right scan reads each region once.
 */
function regionReader(text: string, levels: Levels, boundary: string, test: (region: string) => boolean): (i: number, level: number) => boolean {
  const last = new Map<number, { start: number; end: number; ok: boolean }>()
  const ends = (j: number, level: number): boolean => boundary.includes(text[j]!) && levelAt(levels, j) <= level
  return (i, level) => {
    let region = last.get(level)
    if (region === undefined || i < region.start || i >= region.end) {
      let start = i
      while (start > 0 && !ends(start - 1, level)) start--
      let end = i
      while (end < text.length && !ends(end, level)) end++
      region = { start, end, ok: test(text.slice(start, end)) }
      last.set(level, region)
    }
    return region.ok
  }
}

// ---------- value readers ----------

// How many times each character of the decoded text was percent-encoded (null: none was). A reader ends a value only at
// a delimiter encoded no deeper than the `=` or quote that opened it: in `password=p%26ss` the `&` is data, while in
// `next=%2Fcb%3Fcode%3Dx%26state%3Dy` the encoded `&` ends the encoded `code`.
type Levels = Uint8Array | null
const levelAt = (levels: Levels, i: number): number => (levels === null ? 0 : levels[i]!)

/**
 * Where a string's content ends: the first backslash before its closing quote. The string opened with `quote` after `k`
 * backslashes (its escape level), and a quote closes it when the backslashes before it are `k` plus a whole number of
 * escaped backslash pairs at that level. A raw line break or the end of the text also ends it.
 */
function stringEnd(text: string, from: number, quote: string, k: number, levels: Levels, level: number): number {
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
function bareEnd(text: string, from: number, levels: Levels, level: number): number {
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
function lineEnd(text: string, from: number, levels: Levels, level: number): number {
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

const AUTH_SCHEME =
  /(?:bearer|basic|digest|token|api-?key|aws4-hmac-sha256|aws|negotiate|ntlm|oauth|hawk|hoba|mutual|scram-sha-(?:1|256)|vapid|dpop|mac|sharedkey|ssws|key|geniekey|splunk)[ \t+]+[^\s]/iy

/** A lone word after `name:` is prose ("Authorization: required"); a credential holds a digit, a symbol or a capital inside. */
const credentialShaped = (v: string): boolean => v.length >= 6 && (/[0-9+/=_~%.-]/.test(v) || /.[A-Z]/.test(v))

// ---------- patterns ----------

const ci = (word: string): string => [...word].map((c) => (/[a-z]/i.test(c) ? `[${c.toUpperCase()}${c.toLowerCase()}]` : c)).join('')
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

// A secret glued to a letter or digit is part of a longer word (`task-force` holds `sk-force`), so most kinds need a
// clean left edge. The last letter of a JSON escape (`\n`, `\t`, `\u0020`) is not part of a word, so it counts as one.
const ESCAPE_BEFORE = String.raw`\\[nrtbf]|\\u[0-9A-Fa-f]{4}`
const EDGE = String.raw`(?<=^|[^A-Za-z0-9]|${ESCAPE_BEFORE})`
// A JWT's segments are base64url, so `_` and `-` before `eyJ` mean the same run.
const JWT_EDGE = String.raw`(?<=^|[^A-Za-z0-9_-]|${ESCAPE_BEFORE})`
// A name starts a word: not after a word character, a hyphen (`x-api-key` is read whole) or a backslash (`\\npassword` is
// an escaped newline, then the name). One character back only: a marker's `]` must never let a name start sooner than
// the text it replaced did, or the next scrub would find more.
const NAME_EDGE = String.raw`(?:(?<=${ESCAPE_BEFORE})|(?<![A-Za-z0-9_.\\-]))`

const PEM_LABEL = String.raw`(?:[ +][A-Z0-9]{1,12}){0,4}[ +]PRIVATE[ +]KEY(?:[ +]BLOCK)?-----`
// The body is base64, whitespace and escapes, plus the header lines an encrypted PEM (`Proc-Type:`, `DEK-Info:`) or a
// PGP block (`Version:`, `Comment:`) carries at the start of a line. A truncated block is cut by `truncatedPemEnd`.
const PEM =
  String.raw`-----BEGIN${PEM_LABEL}` +
  String.raw`(?:(?<=[\r\n]|\\n|-----)[A-Za-z][A-Za-z0-9-]{0,30}:[ \t+][^\r\n\\]{0,256}|[A-Za-z0-9+/=\s\\])*` +
  String.raw`(?<pemEnd>-----END${PEM_LABEL})?`

const SEG = '[A-Za-z0-9_-]'
// Header and payload both start with base64url of `{"`, which is why `eyJ` is required: a bare dotted string is also a
// file name or a domain. Five parts is a JWE (its key segment is empty in `dir` mode), three a JWS.
const JWT = String.raw`eyJ${SEG}{4,}\.(?:${SEG}*\.${SEG}+\.${SEG}+\.${SEG}*|${SEG}{4,}\.${SEG}*)`

const API_KEYS = [
  // Langfuse keys are `pk-lf-<uuid>` and `sk-lf-<uuid>`.
  '(?:pk|sk)-lf-[A-Za-z0-9-]{8,}',
  // OpenAI-style keys; a digit and a capital keep product slugs (`sk-blue-cotton-shirt-large`) out.
  'sk-(?=[A-Za-z0-9_-]{0,100}[0-9])(?=[A-Za-z0-9_-]{0,100}[A-Z])[A-Za-z0-9_-]{20,}',
  'gh[pousr]_[A-Za-z0-9]{20,}',
  'github_pat_[A-Za-z0-9_]{20,}',
  'xox[a-z]-[A-Za-z0-9-]{8,}',
  'xapp-[A-Za-z0-9-]{8,}',
  'shp[a-z]{2,4}_[A-Za-z0-9]{16,}',
  '(?:AKIA|ASIA)[A-Z0-9]{16}',
  'AIza[A-Za-z0-9_-]{35}',
  '(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}',
  'whsec_[A-Za-z0-9]{16,}',
]
const GOOGLE_OAUTH = [
  String.raw`ya29\.[A-Za-z0-9_-][A-Za-z0-9_.-]{14,}[A-Za-z0-9_-]`,
  // A refresh token is `1//0...`; a JSON encoder may write the slashes as `\/`.
  String.raw`1(?:\\{0,3}/){2}0[A-Za-z0-9_-]{16,}`,
  'GOCSPX-[A-Za-z0-9_-]{16,}',
]
// `scheme://user:password@host`: the password is the secret; the last `@` before the path ends it.
const URL_CREDENTIAL = String.raw`[A-Za-z][A-Za-z0-9+.-]{1,20}:(?:\\{0,3}/){2}[^\s/?#@:"'<>\\[\]]{0,128}:[^\s/?#"'<>\\[\]]{1,256}@`
const TOKEN_CHAR = String.raw`(?:[A-Za-z0-9._~+/%-]|\\/)`
// A bare `Bearer <token>` in a log line or an error text. "Bearer" and "Basic" are ordinary words, so a bare one needs a
// long token that holds a digit (or, base64 for Basic, a digit or `+/=`).
const BARE_AUTH = [
  String.raw`${ci('bearer')}[ \t+]{1,8}(?=${TOKEN_CHAR}{0,512}[0-9])${TOKEN_CHAR}{16,}=*`,
  String.raw`${ci('basic')}[ \t+]{1,8}(?=[A-Za-z0-9+/]{0,512}[0-9+/=])[A-Za-z0-9+/]{12,}={0,2}`,
]

/**
 * The combined pattern. Order matters only where two alternatives start at the same place: the more specific goes first.
 * The name alternative is last, because it is the only one a value check can turn down, and a turned-down match moves
 * one character on without trying what came after it.
 */
function source(needles: readonly string[], edges: boolean): string {
  const at = (edge: string): string => (edges ? edge : '')
  return [
    String.raw`(?<marker>\[secret:[a-z_]{1,24}\])`,
    // A known value also takes the rest of the word it sits in, so a run of repeats is one hit, not one per repeat.
    ...(needles.length > 0 ? [`(?<known>(?:${needles.map(escapeRe).join('|')})[A-Za-z0-9_-]*)`] : []),
    `(?<pem>${PEM})`,
    `(?<jwt>${at(JWT_EDGE)}${JWT})`,
    `(?<anthropic>${at(EDGE)}sk-ant-[A-Za-z0-9_-]{8,})`,
    `(?<apiKey>${at(EDGE)}(?:${API_KEYS.join('|')}))`,
    `(?<oauthToken>${at(EDGE)}(?:${GOOGLE_OAUTH.join('|')}))`,
    `(?<urlCredential>${at(EDGE)}${URL_CREDENTIAL})`,
    `(?<bareAuth>${at(EDGE)}(?:${BARE_AUTH.join('|')}))`,
    String.raw`${at(NAME_EDGE)}(?<name>-{0,2}[A-Za-z][A-Za-z0-9_.-]{0,63})(?<close>\\*["']|\])?(?<sep>[ \t+]{0,8}[:=][ \t+]{0,8})`,
  ].join('|')
}

interface Scanner {
  /** Finds the next hit, honouring each pattern's left edge. */
  main: RegExp
  /** The same pattern without left edges, tried only where a hit just ended: a marker will stand there next time. */
  afterHit: RegExp
}

// ---------- known values ----------

/** A needle that ends with the start of a marker could match across one on the next scrub. Never a real secret. */
const touchesMarker = (needle: string): boolean => {
  if (needle.includes(MARKER_START)) return true
  for (let i = 1; i < MARKER_START.length; i++) if (needle.endsWith(MARKER_START.slice(0, i))) return true
  return false
}

/** `known` as the strings to find in the decoded text: each value raw, JSON-escaped one to three times, and with `+` for spaces (a form body). */
function knownNeedles(known: readonly string[]): string[] {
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

let cached: { key: string; scanner: Scanner } | undefined

function scannerFor(known: readonly string[]): Scanner {
  const key = known.join('\u0000')
  if (cached?.key !== key) {
    const needles = knownNeedles(known)
    cached = { key, scanner: { main: new RegExp(source(needles, true), 'g'), afterHit: new RegExp(source(needles, false), 'y') } }
  }
  return cached.scanner
}

// ---------- percent-encoding ----------

const hexValue = (c: number): number => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1)

/**
 * `text` with each `%XX` of an ASCII character decoded, and for each decoded character (plus the end) where it starts in
 * `text`; null when there is nothing to decode. Other bytes stay encoded: no secret syntax needs them.
 */
function percentDecoded(text: string, levels: Levels = null): { text: string; from: Int32Array; levels: Uint8Array } | null {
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
  if (kind === null) return undefined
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
  const end = quoted ? stringEnd(text, start, text[q]!, q - at, levels, levelAt(levels, q)) : bareEnd(text, at, levels, level)
  if (end === start || text.startsWith(MARKER_START, start)) return undefined
  if (quoted || tight) return hitOf(start, end, kind)
  if (quotedKey) return /^(?:null|true|false)$/.test(text.slice(start, end)) ? undefined : hitOf(start, end, kind)
  // `name: value` or `name = value`: a header line, YAML, an INI file, or prose.
  if (kind === 'bearer') {
    AUTH_SCHEME.lastIndex = start
    if (AUTH_SCHEME.test(text)) return hitOf(start, lineEnd(text, start, levels, level), kind)
  }
  // A cookie header starts `name=value`. Decided on that first token, so turning a line down never costs the line.
  if (kind === 'cookie') return text.slice(start, end).includes('=') ? hitOf(start, lineEnd(text, start, levels, level), kind) : undefined
  return credentialShaped(text.slice(start, end)) ? hitOf(start, end, kind) : undefined
}

const PEM_HEADER_LINE = /[A-Za-z][A-Za-z0-9-]{0,30}:[ \t+][^\r\n\\]{0,256}/y

/**
 * Where a block with no END line stops: at its first space or tab outside a header line. A whole block may have its
 * lines joined by spaces (a key pasted into one line), but without the END line nothing marks where it stops, and the
 * words after it (`Cookie: sid=…`) must stay readable to the rules that redact them.
 */
function truncatedPemEnd(text: string, bodyStart: number, end: number): number {
  let i = bodyStart
  while (i < end && (text[i] === ' ' || text[i] === '\t')) i++
  let lineStart = true
  for (; i < end; i++) {
    if (lineStart) {
      PEM_HEADER_LINE.lastIndex = i
      if (PEM_HEADER_LINE.test(text) && PEM_HEADER_LINE.lastIndex <= end) {
        i = PEM_HEADER_LINE.lastIndex - 1
        lineStart = false
        continue
      }
    }
    const c = text[i]
    if (c === ' ' || c === '\t') return i
    lineStart = c === '\n' || c === '\r' || (c === 'n' && text[i - 1] === '\\')
  }
  // In a form body a space is `+`, which base64 also uses, so the block runs on into `+Cookie` and stops at the `:`.
  // A body word that ends at a `:` is that name, not key text.
  if (text[end] === ':') {
    let j = end
    while (j > bodyStart && /[A-Za-z0-9]/.test(text[j - 1])) j--
    if (j < end && j > bodyStart && text[j - 1] === '+' && /[A-Za-z]/.test(text[j])) return j - 1
  }
  return end
}

interface Contexts {
  query: (i: number, level: number) => boolean
  json: (i: number, level: number) => boolean
}

function read(text: string, levels: Levels, m: RegExpExecArray, contexts: Contexts): Read {
  const g = m.groups!
  const start = m.index
  const end = start + m[0].length
  if (g.marker !== undefined) return { end }
  if (g.known !== undefined) return hitOf(start, end, 'known')
  if (g.pem !== undefined) {
    return hitOf(start, g.pemEnd !== undefined ? end : truncatedPemEnd(text, text.indexOf('-----', start + 10) + 5, end), 'private_key')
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
  if (g.bareAuth !== undefined) return hitOf(start, end, 'bearer')
  return readName(text, levels, m, contexts)
}

function scanHits(text: string, levels: Levels, scanner: Scanner): Hit[] {
  const hits: Hit[] = []
  const contexts: Contexts = {
    query: regionReader(text, levels, QUERY_BOUNDARY, queryHasOAuth),
    json: regionReader(text, levels, JSON_BOUNDARY, jsonHasOAuth),
  }
  let pos = 0
  let afterHit = -1
  while (pos < text.length) {
    let m: RegExpExecArray | null = null
    if (pos === afterHit) {
      scanner.afterHit.lastIndex = pos
      m = scanner.afterHit.exec(text)
    }
    if (m === null) {
      scanner.main.lastIndex = pos
      m = scanner.main.exec(text)
      if (m === null) break
    }
    const found = read(text, levels, m, contexts)
    if (found === undefined) {
      pos = m.index + 1
      continue
    }
    if (found.hit !== undefined) {
      hits.push(found.hit)
      afterHit = found.end
    }
    pos = found.end
  }
  return hits
}

function scrubText(text: string, scanner: Scanner): string {
  const layers: Int32Array[] = []
  let view = text
  let levels: Levels = null
  for (let i = 0; i < MAX_DECODES; i++) {
    const decoded = percentDecoded(view, levels)
    if (decoded === null) break
    layers.push(decoded.from)
    view = decoded.text
    levels = decoded.levels
  }
  let hits = scanHits(view, levels, scanner)
  if (hits.length === 0) return text
  for (let l = layers.length - 1; l >= 0; l--) {
    const from = layers[l]!
    hits = hits.map((h) => ({ start: from[h.start]!, end: from[h.end]!, kind: h.kind }))
  }
  let out = ''
  let at = 0
  for (const h of hits) {
    out += text.slice(at, h.start) + marker(h.kind)
    at = h.end
  }
  return out + text.slice(at)
}

/** `text` with every credential replaced by `[secret:<kind>]`; `known` is the exact secret values the Worker holds. */
export function scrubSecrets(text: string, known: readonly string[]): string {
  return scrubText(text, scannerFor(known))
}

// ---------- values ----------

/** The kind of a header named by a value (a pair's first item, an entry's `name`): a name, not free text that mentions one. */
const headerKind = (name: unknown): Kind | null =>
  typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? credentialKind(name) : null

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
    if (typeof value === 'string') return ++this.nodes > MAX_NODES ? '[too large]' : scrubText(value, this.scanner)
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
    for (let i = 0; i < list.length; i++) out[i] = i === 1 && pairKind !== null ? redacted(list[1], pairKind) : this.walk(list[i], depth + 1)
    return out
  }

  private fields(record: Record<string, unknown>, depth: number): Record<string, unknown> {
    const entries = Object.keys(record).map((key) => [key, record[key]] as const)
    const oauth = oauthContext(entries)
    // A `{name, value}` or `{key, value}` header entry: the value of one named like a credential.
    let valueKind: Kind | null = null
    for (const [key, v] of entries) if (key === 'name' || key === 'key') valueKind ??= headerKind(v)
    // `fromEntries` defines own properties, so a `__proto__` key stays data instead of changing the prototype.
    return Object.fromEntries(
      entries.map(([key, v]) => {
        const kind = key === 'value' && valueKind !== null ? valueKind : (credentialKind(key) ?? (oauth && isCodeOrState(key) ? 'oauth' : null))
        return [key, kind === null ? this.walk(v, depth + 1) : redacted(v, kind)]
      }),
    )
  }
}

/**
 * `value` as JSON.stringify would see it, with every string scrubbed (see `scrubSecrets`) and every field named like a
 * credential replaced whole; keys are kept. A cycle, a nesting past the depth limit or a value past the size limit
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
