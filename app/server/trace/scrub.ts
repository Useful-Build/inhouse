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
//  - a credential name taken is skipped whole, but its letters are read as text of their own: a glued key goes at once;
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
  let code: unknown
  let state = false
  for (const [name, value] of names) {
    const n = norm(name)
    if (OAUTH_SIGNS.has(n)) return true
    if (n === 'code') code = value
    if (n === 'state') state = true
  }
  return state && typeof code === 'string' && looksRandom(code) && (callback || code.includes('/'))
}

const QUERY_PARAM = /(?:^|[?&;#])([A-Za-z_][A-Za-z0-9_.-]{0,63})=([^&#]*)/g
const OAUTH_PATH = /\/(?:oauth2?|authorize|callback|token)(?=[/?#]|$)/i
const queryHasOAuth = (region: string): boolean =>
  OAUTH_PATH.test(region) || oauthContext([...region.matchAll(QUERY_PARAM)].map((m) => [m[1]!, m[2]] as const), true)

// A key's escape run is read from its start only: a match tried at every backslash of a long run rescans the run.
const JSON_KEY = /(?<!\\)\\*["']([A-Za-z_][A-Za-z0-9_.-]{0,63})\\*["'][ \t]*:[ \t]*(?:\\*["']([^"'\\]*))?/g
const jsonHasOAuth = (region: string): boolean => oauthContext([...region.matchAll(JSON_KEY)].map((m) => [m[1]!, m[2]] as const), false)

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

/**
 * Whether a lone value after `name:` is a credential, not prose ("Password: required"). A credential holds a digit, a
 * symbol or a capital inside. A header-style name (`x-api-key`, `X-Shopify-Access-Token`: hyphenated, so not a word in
 * a sentence) takes any value of 12 characters or more, letters only included, as no English word after it is that long.
 */
const credentialShaped = (v: string, name: string): boolean =>
  v.length >= 6 && (/[0-9+/=_~%.-]/.test(v) || /.[A-Z]/.test(v) || (v.length >= 12 && /^-*[A-Za-z0-9]+-/.test(name)))
/**
 * A lone value after `name:` longer than this is taken without the prose check. A turned-down value is read again from
 * the next name inside it (`password:password:...`), so only a short one may be turned down, or the scan is quadratic;
 * and an unbroken run this long is no word in a sentence.
 */
const MAX_PROSE_VALUE = 64
// A scheme no list can hold (`Klaviyo-API-Key <key>`, `Bot <token>`): a word, then the credential.
const AUTH_WORD = /[A-Za-z][A-Za-z0-9_.-]{0,40}[ \t+]{1,8}(?=([^\s"'\\,;&]{1,64}))/y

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
    `(?<cliUser>${at(CLI_EDGE)}${CLI_USER})`,
    String.raw`${at(NAME_EDGE)}(?<name>-{0,2}[A-Za-z][A-Za-z0-9_.-]{0,63})(?<close>\\*["']|\])?(?<sep>[ \t+]{0,8}[:=][ \t+]{0,8})`,
  ].join('|')
}

interface Scanner {
  /** Finds the next hit, honouring each pattern's left edge. */
  main: RegExp
  /** The same pattern without left edges, tried only where a hit just ended: a marker will stand there next time. */
  afterHit: RegExp
  /** The known values alone, matched in the text as written before any decoding; null with none. */
  known: RegExp | null
  /** The same, tried at one place. */
  knownAt: RegExp | null
  /** Each known-value needle with its KMP failure table, for a value a size cap cut short. */
  cutNeedles: readonly CutNeedle[]
}

interface CutNeedle {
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
    const knownSource = `(?:${needles.map(escapeRe).join('|')})[A-Za-z0-9_-]*`
    cached = {
      key,
      scanner: {
        main: new RegExp(source(needles, true), 'g'),
        afterHit: new RegExp(source(needles, false), 'y'),
        known: needles.length > 0 ? new RegExp(knownSource, 'g') : null,
        knownAt: needles.length > 0 ? new RegExp(knownSource, 'y') : null,
        cutNeedles: needles.map((needle) => ({ needle, fail: failureTable(needle) })),
      },
    }
  }
  return cached.scanner
}

function failureTable(needle: string): Int32Array {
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
function cutKnownStart(text: string, needles: readonly CutNeedle[]): number {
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

/** `hits` with the cut known value at `start..end` added: hits inside it go, one running into it reaches the end. */
function withCutHit(hits: Hit[], start: number, end: number): Hit[] {
  const out = hits.filter((h) => h.start < start)
  const last = out.at(-1)
  if (last !== undefined && last.end > start) out[out.length - 1] = { ...last, end }
  else out.push({ start, end, kind: 'known' })
  return out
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
  // A value already replaced: the name is passed over as the first scrub did (checked first, as `[` ends a bare value).
  if (text.startsWith(MARKER_START, start)) return { end: start }
  if (end === start) return undefined
  // An Authorization value is a scheme and a credential, in a header line, after `=` (a Java map, a form field) or bare
  // after a quoted name. Read before the prose check, which would take the scheme word and leave the credential.
  if (kind === 'bearer' && !quoted) {
    AUTH_SCHEME.lastIndex = start
    let credential = AUTH_SCHEME.test(text) ? AUTH_SCHEME.lastIndex - 1 : -1
    if (credential < 0) {
      AUTH_WORD.lastIndex = start
      const word = AUTH_WORD.exec(text)
      // After an unlisted word, prose ("required for all requests") is told from a credential by the next word alone.
      if (word !== null && (word[1]!.length >= 12 || credentialShaped(word[1]!, name))) credential = AUTH_WORD.lastIndex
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
function truncatedPemEnd(text: string, levels: Levels, start: number, bodyStart: number): number {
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

// Where a hit ending at `end` really ends: past any known value it stops inside (a truncated key read to a quote in one),
// whose tail no scrub would take again. Only starts one needle's length back are tried: bounded work per hit.
function throughKnown(text: string, end: number, { knownAt, cutNeedles }: Scanner): number {
  const longest = cutNeedles[0]?.needle.length ?? 0
  for (let s = Math.max(0, end - longest + 1); knownAt !== null && s < end; s++) {
    knownAt.lastIndex = s
    if (knownAt.test(text) && knownAt.lastIndex > end) [end, s] = [knownAt.lastIndex, Math.max(s, knownAt.lastIndex - longest)]
  }
  return end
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
    // A key glued into a name taken (`sk-xoxb-Authorization`) is read now; a name holds no `:` or `=` to read again.
    const nameEnd = m.index + (m.groups!.name?.length ?? 0)
    for (const h of scanHits(text.slice(m.index, nameEnd), levels?.subarray(m.index, nameEnd) ?? null, scanner)) {
      hits.push({ start: m.index + h.start, end: m.index + h.end, kind: h.kind })
    }
    const hitEnd = found.hit === undefined ? -1 : throughKnown(text, found.hit.end, scanner)
    if (found.hit !== undefined) hits.push({ ...found.hit, end: hitEnd })
    pos = Math.max(found.end, hitEnd)
    if (found.hit !== undefined) afterHit = pos
  }
  return hits
}

function scrubText(written: string, scanner: Scanner): string {
  // Decoding can eat a known value's first characters (`%0c` then `cGst...` decodes to a form feed then `Gst...`), so
  // known values go from the text as written first, one cut short at the end too (or a shorter value matching its start
  // leaves the rest, a lone `\` of a split escape). Without a `%` the decoded scan below sees the same text.
  let text = written
  if (scanner.known !== null && written.includes('%')) {
    const hits = [...written.matchAll(scanner.known)].map((m): Hit => ({ start: m.index, end: m.index + m[0].length, kind: 'known' }))
    const cut = cutKnownStart(written, scanner.cutNeedles)
    text = render(written, cut === -1 ? hits : withCutHit(hits, cut, written.length))
  }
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
  const cut = cutKnownStart(view, scanner.cutNeedles)
  if (cut !== -1) hits = withCutHit(hits, cut, view.length)
  if (hits.length === 0) return text
  for (let l = layers.length - 1; l >= 0; l--) {
    const from = layers[l]!
    hits = hits.map((h) => ({ start: from[h.start]!, end: from[h.end]!, kind: h.kind }))
  }
  return render(text, hits)
}

/** `text` with each hit, in order and apart, replaced by its marker. */
const render = (text: string, hits: readonly Hit[]): string =>
  hits.map((h, i) => text.slice(i === 0 ? 0 : hits[i - 1]!.end, h.start) + marker(h.kind)).join('') + text.slice(hits.at(-1)?.end ?? 0)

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
