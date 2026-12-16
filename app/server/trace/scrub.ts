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
// rules replaced (scrub-baseline.ts) is replaced here.
// Linear time: every lookbehind is bounded, every pattern that can scan far either succeeds (consuming what it scanned)
// or can only start where the character before it can't continue its body, the value readers read each character
// once, and a hit is reread from at most `OVERRUN_REACH` characters back and `TAIL` on.

import { cutKnownStart, decodedLayers, failureTable, inLastLayer, knownNeedles, knownWordSpans, levelAt, MARKER_START, merged, needleIndex, needleReach } from './scrub-known.ts'
import type { CutNeedle, Levels, NeedleIndex } from './scrub-known.ts'
import { AUTH_SCHEME, AUTH_WORD, AUTH_WORD_ONLY, bareEnd, credentialShaped, lineEnd, MAX_PROSE_VALUE, regionReader, stringEnd, truncatedPemEnd } from './scrub-read.ts'

type Kind = 'known' | 'private_key' | 'jwt' | 'anthropic' | 'api_key' | 'oauth' | 'bearer' | 'cookie' | 'credential'

const marker = (kind: Kind): string => `[secret:${kind}]`
const MARKER_SOURCE = String.raw`\[secret:[a-z_]{1,24}\]`

/** Nested values deeper than this are replaced by a marker rather than walked. */
const MAX_DEPTH = 64
/** Objects, arrays and strings walked in one value; past it each is replaced by a marker rather than walked. */
const MAX_NODES = 200_000

// ---------- credential names ----------

const norm = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Names whose value is an OAuth secret, normalized (`access_token`, `accessToken` and `ACCESS-TOKEN` are all `accesstoken`). */
export const OAUTH_NAMES: ReadonlySet<string> = new Set(['accesstoken', 'refreshtoken', 'idtoken', 'clientsecret', 'codeverifier'])
// Names that end like a credential but hold a page cursor. `max_tokens`, `input_tokens`, `tokens_used` and
// `token_count` never reach the list below: they don't end in a credential word.
const CURSOR_NAMES = new Set(['pagetoken', 'nextpagetoken', 'prevpagetoken', 'previouspagetoken', 'nexttoken', 'continuationtoken', 'synctoken'])
/** A name that ends in one of these words, normalized, holds a credential (`db_password`, `X-Shopify-Access-Token`, `PHPSESSID`). */
export const CREDENTIAL_WORDS: readonly string[] = [
  'token', 'secret', 'password', 'passwd', 'passphrase', 'credential', 'credentials', 'apikey', 'privatekey', 'secretkey',
  'secretaccesskey', 'signingkey', 'encryptionkey', 'masterkey', 'sessionkey', 'sessionid', 'sessid',
]
const CREDENTIAL_END = new RegExp(`(?:${CREDENTIAL_WORDS.join('|')})$`)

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
// callback or token path before the query, or `code` and `state` together as a callback carries them. In a query
// string (a callback URL) the code must look random: letters and digits, and 16 characters or a symbol, as GitHub's
// 20 hex and Google's `4/0Af...` do and `?code=SUMMERSALE10&state=open` doesn't. In an object a generated discount or
// gift code beside its status (`{"code":"WELCOME10ABCD1234","state":"active"}`) looks just as random, so there only
// Google's slash shape counts without a sibling. The context is the one query string or form body, or the one JSON
// object (in text, the stretch between braces), that holds the name.
const OAUTH_SIGNS = new Set(['redirecturi', 'clientid', 'granttype', 'codechallenge', 'responsetype', ...OAUTH_NAMES])
const isCodeOrState = (name: string): boolean => {
  const n = norm(name)
  return n === 'code' || n === 'state'
}
const looksRandom = (v: string): boolean =>
  v.length >= 8 && /[A-Za-z]/.test(v) && /[0-9]/.test(v) && !/\s/.test(v) && (v.length >= 16 || /[^A-Za-z0-9]/.test(v))

function oauthContext(names: Iterable<readonly [name: string, value: unknown]>, callback: boolean): boolean {
  // Any one `code` that looks like one is enough: a parameter seen inside another's value can only add context. A name
  // counts by how it ends too: a hit ending inside it leaves a marker and the rest, which the next scrub reads as one.
  let code = false
  let state = false
  for (const [name, value] of names) {
    const n = norm(name)
    for (const sign of OAUTH_SIGNS) if (n.endsWith(sign)) return true
    if (n.endsWith('code') && typeof value === 'string' && looksRandom(value) && (callback || value.includes('/'))) code = true
    if (n.endsWith('state')) state = true
  }
  return state && code
}

// A value is read, not taken: a `?name=` inside one counts too, or a marker splitting the region would uncover it. A
// name may start anywhere (`=AKIA...redirect_uri=`): a hit ending right before it leaves it first after a marker. Only
// a value's start is looked at (a code is short), so `code=code=...` costs no rescan of the rest per name. It ends at a
// space: one encoded deeper than the region (`%2520`) doesn't end the region, but a hit after it ends the next scrub's,
// so a value that holds one would look random only once that marker cut it short.
const QUERY_PARAM = /([A-Za-z_][A-Za-z0-9_.-]{0,63})=(?=([^&#\s]{0,256}))/g
const OAUTH_PATH = /\/(?:oauth2?|authorize|callback|token)/gi
// The path's last segment ends at `/`, `?` or `#`, at the region's end, or where a hit starts (`endsAt`): a marker there
// ends the next scrub's region (`/token` then a known value glued on).
function queryHasOAuth(region: string, endsAt: (i: number) => boolean): boolean {
  for (const m of region.matchAll(OAUTH_PATH)) {
    const end = m.index + m[0].length
    if (end === region.length || '/?#'.includes(region[end]!) || endsAt(end)) return true
  }
  return oauthContext([...region.matchAll(QUERY_PARAM)].map((m) => [m[1]!, m[2]] as const), true)
}

// A key's escape run is read from its start only: a match tried at every backslash of a long run rescans the run.
const JSON_KEY = /(?<!\\)\\*["']([A-Za-z_][A-Za-z0-9_.-]{0,63})\\*["'][ \t]*:[ \t]*(?:\\*["']([^"'\\]*))?/g
const jsonHasOAuth = (region: string): boolean => oauthContext([...region.matchAll(JSON_KEY)].map((m) => [m[1]!, m[2]] as const), false)

const QUERY_BOUNDARY = ' \t\r\n\f\v"\'<>{}[]\\`|^'
const JSON_BOUNDARY = '{}[]'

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
// A command-line flag follows a space or a quote, never a word or another flag's hyphen.
const CLI_EDGE = String.raw`(?<=^|[^A-Za-z0-9_-]|${ESCAPE_BEFORE})`
const NAME_EDGE = String.raw`(?:(?<=${ESCAPE_BEFORE})|(?<![A-Za-z0-9_.\\-]))`

const PEM_LABEL = String.raw`(?:[ +][A-Z0-9]{1,12}){0,4}[ +]PRIVATE[ +]KEY(?:[ +]BLOCK)?-----`
// The body is base64, whitespace and escapes, plus the header lines an encrypted PEM (`Proc-Type:`, `DEK-Info:`) or a
// PGP block (`Version:`, `Comment:`) carries at the start of a line. A header line never crosses `-----`: one that
// swallowed the next block's BEGIN line would read every block to the end of the text. A truncated block ends where
// `truncatedPemEnd` says.
const PEM =
  String.raw`-----BEGIN${PEM_LABEL}` +
  String.raw`(?:(?<=[\r\n]|\\n|-----)[A-Za-z][A-Za-z0-9-]{0,30}:[ \t+](?:(?!-----)[^\r\n\\]){0,256}|[A-Za-z0-9+/=\s\\])*` +
  String.raw`(?<pemEnd>-----END${PEM_LABEL})?`

const SEG = '[A-Za-z0-9_-]'
// Header and payload both start with base64url of `{"`, which is why `eyJ` is required: a bare dotted string is also a
// file name or a domain. Five parts is a JWE (its key segment is empty in `dir` mode), three a JWS.
const JWT = String.raw`eyJ${SEG}{4,}\.(?:${SEG}*\.${SEG}+\.${SEG}+\.${SEG}*|${SEG}{4,}\.${SEG}*)`

const API_KEYS = [
  // Langfuse keys are `pk-lf-<uuid>` and `sk-lf-<uuid>`.
  '(?:pk|sk)-lf-[A-Za-z0-9-]{8,}',
  // OpenAI keys: a project, service account or admin key, or a legacy `sk-` and an unbroken run of 20+ letters and
  // digits. A SKU or a slug (`sk-1234-ABCD-blue-cotton-tee-xl`) breaks into short hyphenated words.
  'sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}',
  'sk-(?=[A-Za-z0-9]{0,100}[0-9])(?=[A-Za-z0-9]{0,100}[A-Za-z])[A-Za-z0-9]{20,}[A-Za-z0-9_-]*',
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
// `curl -u user:password` and its long forms. The whole pair goes: with Stripe's `-u sk_live_...:` the user is the key.
const CLI_USER = String.raw`(?:-[uU]|--(?:proxy-)?user)(?:[ \t+]{1,8}|=)\\{0,3}["']?(?<cliValue>[^\s:'"\\[\]]{1,128}:[^\s'"\\]{0,256})`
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
function source(needles: readonly string[], edges: boolean, afterKnown = false, names = true): string {
  const at = (edge: string): string => (edges ? edge : '')
  const all = [
    `(?<marker>${MARKER_SOURCE})`,
    // A known value takes the rest of the word it ends in as a hit that runs to a known value's end does (`scanHits`).
    ...(needles.length > 0 ? [`(?<known>${needles.map(escapeRe).join('|')})`] : []),
    `(?<pem>${PEM})`,
    `(?<jwt>${at(JWT_EDGE)}${JWT})`,
    `(?<anthropic>${at(EDGE)}sk-ant-[A-Za-z0-9_-]{8,})`,
    `(?<apiKey>${at(EDGE)}(?:${API_KEYS.join('|')}))`,
    `(?<oauthToken>${at(EDGE)}(?:${GOOGLE_OAUTH.join('|')}))`,
    `(?<urlCredential>${at(EDGE)}${URL_CREDENTIAL})`,
    `(?<bareAuth>${at(EDGE)}(?:${BARE_AUTH.join('|')}))`,
    `(?<cliUser>${at(CLI_EDGE)}${CLI_USER})`,
    // Where a hit ran to the end of a known value, a name glued on may start mid-word (`...6token:`, `..._token=`). The
    // name's run is taken whole (a lookahead and its backreference, an atomic group): no shorter run can be followed by
    // a closing quote or a separator, so trying each one at every position of a long word is wasted.
    String.raw`${at(NAME_EDGE)}(?<name>${afterKnown ? '' : '-{0,2}'}(?=(?<nameRun>${afterKnown ? '[A-Za-z0-9_.-]' : '[A-Za-z]'}[A-Za-z0-9_.-]{0,63}))\k<nameRun>)(?<close>\\*["']|\])?(?<sep>[ \t+]{0,8}[:=][ \t+]{0,8})`,
  ]
  return (names ? all : all.slice(0, -1)).join('|')
}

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
  // No value, or one already replaced: the scan goes on from the next character, which the first scrub also read.
  if (end === start || text.startsWith(MARKER_START, start)) return undefined
  // An Authorization value is a scheme and a credential, in a header line, after `=` (a Java map, a form field) or bare
  // after a quoted name. Read before the prose check, which would take the scheme word and leave the credential.
  if (kind === 'bearer' && !quoted) {
    AUTH_SCHEME.lastIndex = start
    let credential = AUTH_SCHEME.test(text) ? AUTH_SCHEME.lastIndex - 1 : -1
    if (credential < 0) {
      AUTH_WORD.lastIndex = start
      const word = AUTH_WORD.exec(text)
      // After an unlisted word, prose ("required for all requests") is told from a credential by the next word alone.
      // A secret there (`ok Bearer <token>`) is the credential too, as the marker it becomes is on the next scrub.
      const next = word?.[1]
      if (next !== undefined && (next.length >= 12 || credentialShaped(next, name) || contexts.hitAt(AUTH_WORD.lastIndex))) credential = AUTH_WORD.lastIndex
      AUTH_WORD_ONLY.lastIndex = start
      if (word === null && AUTH_WORD_ONLY.test(text) && contexts.hitAt(AUTH_WORD_ONLY.lastIndex)) credential = AUTH_WORD_ONLY.lastIndex
    }
    if (credential >= 0) return hitOf(start, tight || quotedKey ? bareEnd(text, credential, levels, level) : lineEnd(text, start, levels, level), kind)
  }
  if (quoted || tight) return hitOf(start, end, kind)
  if (quotedKey) return /^(?:null|true|false)$/.test(text.slice(start, end)) ? undefined : hitOf(start, end, kind)
  // `name: value` or `name = value`: a header line, YAML, an INI file, or prose.
  const value = end - start > MAX_PROSE_VALUE ? null : text.slice(start, end)
  // A cookie header starts `name=value`. Decided on that first token, so turning a line down never costs the line.
  if (kind === 'cookie') return value === null || value.includes('=') ? hitOf(start, lineEnd(text, start, levels, level), kind) : undefined
  return value === null || credentialShaped(value, name) ? hitOf(start, end, kind) : undefined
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
  if (g.bareAuth !== undefined) return hitOf(start, end, 'bearer')
  if (g.cliUser !== undefined) return hitOf(end - g.cliValue!.length, end, 'credential')
  return readName(text, levels, m, contexts)
}

// Where a hit really ends: past a known value it stops inside (a truncated key read to a quote in one), whose tail no
// scrub would take again. Every occurrence, overlapping ones too, is found in one pass over the text.
function knownEnds(text: string, scanner: Scanner): { endOf: (end: number) => number; isKnownEnd: (end: number) => boolean } {
  const reach = scanner.index !== null && text.search(scanner.needles!) !== -1 ? needleReach(text, scanner.index) : null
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
const NAME_CHAR = /[A-Za-z0-9_.-]/
const SCHEME_CHAR = /[A-Za-z0-9+.-]/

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
  const runStart = (from: number, char: RegExp): number => {
    let p = from
    while (p > start && from - p < 64 && char.test(text[p - 1]!)) p--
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
  const consider = (m: RegExpExecArray): void => {
    // A hit starts no sooner than its match, and a name's after its separator.
    if ((m.groups!.name !== undefined ? m.index + m[0].length : m.index) >= bestStart) return
    const h = read(text, levels, m, contexts)?.hit
    if (h === undefined || h.end <= end || h.start >= bestStart) return
    // A JWT's payload starts with `eyJ` too: read alone, it takes the `.` after the token as an empty last segment. Not
    // after a JWT that started at or inside an earlier hit (`inner`): what ran over its header leaves the payload where
    // a scan reads one from (`xoxb-UeyJ....eyJ....done.`, a known value's word tail then `eyJ....eyJ....done.`).
    if (!inner && hit.kind === 'jwt' && m.groups!.jwt !== undefined && /^\.+$/.test(text.slice(end, h.end))) return
    best = m
    bestStart = h.start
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
    consider(m)
    p = m.index + 1
    if (m.groups!.name === undefined) continue
    // A name read again from inside its run ends at the same separator and reads the same value: only another pattern
    // starting there may read past sooner (`...AKIA...sk-proj-...set-cookie: `), so only those are tried, then the
    // search goes on past the name.
    const after = m.index + m[0].length
    for (; p < Math.min(after, end, bestStart); p++) {
      scanner.afterHitKeys.lastIndex = p
      const k = scanner.afterHitKeys.exec(text)
      if (k !== null) consider(k)
    }
  }
  return best
}

/** The hits in `text` from `from`, of matches that start before `until` (a value may run on past it). */
function scanHits(text: string, levels: Levels, scanner: Scanner, from = 0, edgeAtStart = false, until = Infinity, markedAt: (i: number) => boolean = () => false): Hit[] {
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
  const { endOf, isKnownEnd } = knownEnds(text, scanner)
  let pos = from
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
    if (m.index >= until) break
    const found = read(text, levels, m, contexts)
    if (found === undefined) {
      pos = m.index + 1
      continue
    }
    // What a match passes over before its hit is read now as text of its own: a credential name with its quote and
    // separator (a key glued into it, `sk-xoxb-Authorization`), or `scheme://user:` (`Basic+word+https://u:pw@` in a form
    // body). Once the hit is a marker the next scrub reads them. A name's own start was already tried by every pattern
    // (the name comes last), so its read starts one character on, as the next scrub's does once it turns the name down.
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
    // and ends at its value. Past `scheme://user:`, a value starting after its first character may also run on
    // (`f+-u+s://:a@`: the flag's value holds the URL).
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
    // that each). It holds no other block's start, so this goes one level deep.
    if (m.groups!.pem !== undefined && m.groups!.pemEnd === undefined && found.hit !== undefined && until === Infinity) {
      const body = text.indexOf('-----', m.index + 10) + 5
      const to = Math.min(text.length, found.hit.end + TAIL)
      for (const h of scanHits(text.slice(body, to), levels?.subarray(body, to) ?? null, scanner, 0, false, found.hit.end - body, (i) => markedAt(body + i))) {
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
function knownWords(text: string, scanner: Scanner): Hit[] {
  if (scanner.index === null || text.search(scanner.needles!) === -1) return []
  return knownWordSpans(text, needleReach(text, scanner.index)).map((s) => ({ ...s, kind: 'known' }))
}

/**
 * The hits in `text`, read in its decoded view and mapped back, a known value cut short at its end included. `marked`:
 * where a marker will stand that the scan doesn't see, read as a marker by every rule that asks what follows a word.
 */
function textHits(text: string, scanner: Scanner, marked: readonly number[]): Hit[] {
  const { views, layers, levels } = decodedLayers(text)
  const view = views.at(-1)!
  const markedInView = new Set(marked.map((p) => inLastLayer(layers, 0, p)))
  let hits = [...scanHits(view, levels, scanner, 0, false, Infinity, (i) => markedInView.has(i)), ...knownWords(view, scanner)]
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
      .filter((m) => !m[0].startsWith(MARKER_START))
      .map((m): Hit => ({ start: m.index, end: m.index + m[0].length, kind: 'known' }))
    // Only where a match here runs into it: a cut start alone is left to the decoded scan, which still reads a secret
    // glued in front of it (`ghp_...` then a known value's start) whole.
    const cut = cutKnownStart(written, scanner.cutNeedles)
    if (cut !== -1 && pre.some((h) => h.end > cut)) pre = withCutHit(pre, cut, written.length)
  }
  if (pre.length === 0) return inWritten(pre, textHits(written, scanner, []))
  // The scan reads a marker where each of those values stood, so a secret glued in front of one reads short of the
  // length or digit its pattern asks for (`Bearer PREFIXhunter2hunter2` reads as a bearer token whole). What a hit takes
  // in front of a value, in its line read as written, goes too, and the scan reads a marker where that hit starts.
  const raw: Hit[] = []
  for (let k = 0, end = 0; k < pre.length; k++) {
    if (pre[k]!.start < end) continue
    const start = pre[k]!.start === 0 ? 0 : written.lastIndexOf('\n', pre[k]!.start - 1) + 1
    end = written.indexOf('\n', pre[k]!.end) + 1 || written.length
    for (const h of textHits(written.slice(start, end), scanner, [])) raw.push({ start: h.start + start, end: h.end + start, kind: h.kind })
  }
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
  return merged([...inWritten(pre, textHits(render(written, pre), scanner, marked)), ...heads, ...knownWords(written, scanner)])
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
    for (let i = 0; i < list.length; i++) out[i] = i === 1 && pairKind !== null ? redacted(list[1], pairKind) : this.walk(list[i], depth + 1)
    return out
  }

  private fields(record: Record<string, unknown>, depth: number): Record<string, unknown> {
    const entries = Object.keys(record).map((key) => [key, record[key]] as const)
    const oauth = oauthContext(entries, false)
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
