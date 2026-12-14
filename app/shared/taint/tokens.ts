// High-signal tokenizer for leak checks: pure functions, no storage.
// What it captures, what it skips and its known gaps are documented in app/server/egress/taint.ts.
import { ALLOWED_INVISIBLE_ALL } from '../mcp-args-guard.ts'

/**
 * Every token of a result is captured, up to this ceiling; a result with more fails the read (`TaintOverflowError`),
 * so padding a result with junk can never choose which real tokens are dropped. A text file read through `/files/` may
 * hold more (up to `FILE_TAINT_MAX_TOKENS`): its tokens then go to a per-file filter instead (server/egress/taint.ts).
 */
export const TAINT_MAX_TOKENS_PER_RESULT = 5000
/** A text file with more tokens than this fails the read (`TaintOverflowError`), as a result past 5,000 does elsewhere. */
export const FILE_TAINT_MAX_TOKENS = 200_000
/** More candidate tokens than this in one tool call's arguments fails closed (`leak`). */
export const MAX_ARG_CANDIDATES = 4096
/** Total characters/bytes scanned across decoded/nested forms per check before failing closed (`TaintOverflowError`). */
export const MAX_SCAN_BYTES = 1_048_576
/** How deep a JSON string inside a JSON string is unwrapped (the hub's results are double-encoded). */
const MAX_NESTED_JSON = 4
/** A URL or argument run's sub-runs span at most this many `-`/`_`-joined parts. */
const MAX_SPAN_PARTS = 24

const dec = new TextDecoder('utf-8', { fatal: false, ignoreBOM: false })

// Linear-time patterns (no nested quantifiers). Emails are scanned by hand from each `@` (`scanEmails`).
const ORDER_NAME_RE = /#\d{3,}/g
const LONG_DIGITS_RE = /\d{8,}/g
const MIXED_ID_RE = /[A-Za-z0-9_-]{12,}/g
const SEPARATOR_RE = /[-_]/
const BASE64_RUN_RE = /[A-Za-z0-9+/_-]{6,}={0,2}/g
const BASE64URL_RUN_RE = /[A-Za-z0-9_-]{6,}={0,2}/g
const HEX_RUN_RE = /[0-9A-Fa-f]{8,}/g
/** An ISO date with an optional hour (`2026-11-20T10`, cut there by the `:`), or its basic form (`20261120T101500Z`). */
const DATE_SHAPED = [/^\d{4}-\d{2}-\d{2}(?:[Tt]\d{2})?$/, /^\d{8}[Tt]\d{2,6}[Zz]?$/]
const BASIC_DATE_RE = /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/

/** A whole leaf that is one bare Shopify id (as `hub/packs/ecommerce-shopify/shape.ts` GID): no query rides on an exempt id. */
const BARE_GID_RE = /^gid:\/\/shopify\/([A-Za-z0-9]+)\/\d+$/

/**
 * Catalogue data (decision L2), by source and path, never by key name alone: only the fixed-shape Shopify tools, and
 * only these paths of their data (`result.content[].text`, parsed). A `text` path gives up emails only; an
 * id path is skipped when the whole leaf is one bare id of the listed types, and read in full otherwise. The order
 * tools give up only their line items' product fields; every other tool (`code_run`, Slack, anything new,
 * and every connected `mcp:<slug>` tool), `/mcp/` and `/files/` are read in full. Written here as dotted paths for
 * reading; matched as parsed paths (`canonicalPath`), so a key holding `.` or `[]` can't stand in for a path.
 */
const CATALOG_SHAPES: Readonly<Record<string, Readonly<Record<string, 'text' | readonly string[]>>>> = {
  products_search: {
    'items[].id': ['Product'],
    'items[].title': 'text',
    'items[].variants[].id': ['ProductVariant'],
    'items[].variants[].sku': 'text',
    'items[].variants[].title': 'text',
  },
  inventory_levels_get: {
    sku: 'text',
    'matches[].variantId': ['ProductVariant'],
    'matches[].productTitle': 'text',
    'matches[].variantTitle': 'text',
  },
  // The order tools: only their line items' product fields. The order's own fields (id, name, note) stay tainted.
  orders_search: { 'items[].lines[].sku': 'text' },
  order_get: {
    'order.lines[].sku': 'text',
    'order.lines[].title': 'text',
    'order.refunds[].lines[].sku': 'text',
    'order.returns[].lines[].sku': 'text',
  },
  refunds_search: { 'items[].lines[].sku': 'text' },
  returns_search: { 'items[].lines[].sku': 'text' },
}
type ShapeRule = 'text' | readonly string[]

/**
 * A parsed JSON path as one string that no key can forge: each object key as `.` and its JSON string (quotes escaped
 * inside), each array step as `[]`. `{"items[].title": x}` is `."items[].title"`, never `."items"[]."title"`.
 */
const keyStep = (key: string) => `.${JSON.stringify(key)}`
/** A dotted shape path (`items[].variants[].id`; its keys hold no `.`, `[` or `]`) in the parsed form `walkJson` builds. */
function canonicalPath(dotted: string): string {
  let out = ''
  for (const part of dotted.split('.')) {
    const m = /^([^[\]]+)((?:\[\])*)$/.exec(part)
    if (!m) throw new Error(`not a shape path: ${dotted}`)
    out += keyStep(m[1]!) + m[2]!
  }
  return out
}
/** Each tool's catalogue paths, keyed by parsed path. */
const CATALOG_PATHS: ReadonlyMap<string, ReadonlyMap<string, ShapeRule>> = new Map(
  Object.entries(CATALOG_SHAPES).map(([tool, shape]) => [tool, new Map(Object.entries(shape).map(([p, rule]) => [canonicalPath(p), rule]))]),
)
/** Where a hub tool's data sits in its JSON-RPC answer (parsed form). */
const HUB_DATA_PATH = canonicalPath('result.content[].text')

/**
 * Where a captured result came from. `tool`: the hub tool called (null when it can't be read: nothing is catalogue).
 * `accountId`: set when the hub call read a runtime connection (`mcp:<slug>`), which also stores own-token digests
 * in `connection_tokens` and never uses the Shopify catalogue exemption.
 */
export type TaintSource =
  | { route: 'hub'; tool: string | null; accountId?: string }
  /** `accountId`: an `/actions/` answer that carries a connected tool's own answer to a switch write (egress/actions.ts). */
  | { route: 'mcp'; accountId?: string }
  | { route: 'files'; contentType: string }
/**
 * Captures high-signal tokens from a result before it goes back to the container; throws when it can't (fail closed).
 * Resolves to the token count when the store reports one (for the capture's span).
 */
export type CaptureTaint = (body: string, source: TaintSource) => Promise<number | void>

/** A result with more tokens than its read may hold: the read fails closed with this plain reason. */
export class TaintOverflowError extends Error {
  constructor(limit: number = TAINT_MAX_TOKENS_PER_RESULT) {
    super(`the result holds more than ${limit} ids, emails or order numbers`)
    this.name = 'TaintOverflowError'
  }
}

/** Collects distinct lower-cased tokens; past `max` tokens or `maxScanBytes` scanned it throws `TaintOverflowError`. */
class Sink {
  readonly tokens = new Set<string>()
  readonly seenArgs = new Set<string>()
  readonly seenUrls = new Set<string>()
  readonly seenTexts = new Set<string>()
  readonly seenForms = new Set<string>()
  readonly max: number
  readonly maxScanBytes: number
  scanBytes = 0
  constructor(max: number, maxScanBytes = Number.POSITIVE_INFINITY) {
    this.max = max
    this.maxScanBytes = maxScanBytes
  }
  charge(bytes: number): void {
    this.scanBytes += bytes
    if (this.scanBytes > this.maxScanBytes) throw new TaintOverflowError()
  }
  add(token: string): void {
    this.tokens.add(token.toLowerCase())
    if (this.tokens.size > this.max) throw new TaintOverflowError(this.max)
  }
  all(): string[] {
    return [...this.tokens]
  }
}

const isAlnum = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
// local part: letters, digits, `.` `_` `%` `+` `-`; domain: letters, digits, `.` `-`.
const isLocalChar = (c: number) => isAlnum(c) || c === 46 || c === 95 || c === 37 || c === 43 || c === 45
const isDomainChar = (c: number) => isAlnum(c) || c === 46 || c === 45
const isLocalSeparator = (c: string) => c === '.' || c === '_' || c === '-' || c === '+' || c === '%'

/**
 * Finds emails in linear time: from each `@`, expand left over local-part characters (never past the previous `@`)
 * and right over domain characters (which stop at the next `@`), so each character is visited at most twice. The
 * domain is its leading non-empty labels; two or more make an email.
 */
function scanEmails(text: string, emit: (local: string, labels: string[]) => void): void {
  let floor = 0
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    let s = at
    while (s > floor && isLocalChar(text.charCodeAt(s - 1))) s--
    let e = at + 1
    while (e < text.length && isDomainChar(text.charCodeAt(e))) e++
    floor = at + 1
    if (s === at) continue
    const labels: string[] = []
    for (const l of text.slice(at + 1, e).split('.')) {
      if (!l) break
      labels.push(l)
    }
    if (labels.length >= 2) emit(text.slice(s, at), labels)
  }
}

const isDateShaped = (run: string) => DATE_SHAPED.some(re => re.test(run))
const isMixedToken = (run: string) => run.length >= 12 && /[A-Za-z]/.test(run) && /\d/.test(run) && !isDateShaped(run)

/** Every contiguous span of a run's `-`/`_`-joined parts (separators kept), at most `MAX_SPAN_PARTS` parts long. */
function spansOf(run: string, emit: (span: string) => void): void {
  if (!SEPARATOR_RE.test(run)) return
  const parts = run.split(/[-_]/)
  const seps = run.match(/[-_]/g)!
  for (let i = 0; i < parts.length; i++) {
    let span = parts[i]!
    for (let j = i; j < parts.length && j < i + MAX_SPAN_PARTS; j++) {
      if (j > i) span += seps[j - 1]! + parts[j]!
      emit(span)
    }
  }
}

/**
 * Tokenizes `text` into `sink`. `emailsOnly`: a catalogue field (only emails count). `variants`: the egress side, where
 * a token may have adjacent characters: add email local-part suffixes and domain prefixes, and the sub-runs of each run.
 */
function scanText(text: string, sink: Sink, opts: { emailsOnly?: boolean; variants?: boolean } = {}): void {
  if (!text) return
  sink.charge(text.length)
  const key = `${opts.emailsOnly ? 1 : 0}${opts.variants ? 1 : 0}\0${text}`
  if (sink.seenTexts.has(key)) return
  sink.seenTexts.add(key)
  scanEmails(text, (local, labels) => {
    sink.add(`${local}@${labels.join('.')}`)
    if (!opts.variants) return
    const locals = [local]
    for (let i = 0; i < local.length && locals.length < 16; i++) if (isLocalSeparator(local[i]!) && i + 1 < local.length) locals.push(local.slice(i + 1))
    const domains: string[] = []
    for (let n = 2; n <= labels.length && n <= 8; n++) domains.push(labels.slice(0, n).join('.'))
    // A last label with a glued `-x` or `_x` (`example.com-x`) also yields its part before the separator.
    for (const d of [...domains]) {
      const cut = /^(.*\.[A-Za-z0-9]+)[-_]/.exec(d)?.[1]
      if (cut && cut !== d) domains.push(cut)
    }
    for (const l of locals) for (const d of domains) sink.add(`${l}@${d}`)
  })
  if (opts.emailsOnly) return
  for (const m of text.matchAll(ORDER_NAME_RE)) sink.add(m[0])
  for (const m of text.matchAll(LONG_DIGITS_RE)) {
    // The date of a basic-form ISO timestamp (`20261120T101500Z`) is not an id.
    if (BASIC_DATE_RE.test(m[0]) && /^[Tt]\d/.test(text.slice(m.index + 8, m.index + 10))) continue
    sink.add(m[0])
  }
  for (const m of text.matchAll(MIXED_ID_RE)) {
    const run = m[0]
    if (isMixedToken(run)) sink.add(run)
    if (opts.variants) spansOf(run, span => { if (isMixedToken(span)) sink.add(span) })
  }
}

/**
 * Extracts every high-signal token from raw `text`, lower-cased and deduplicated: email addresses, `#` order names
 * with 3+ digits, digit runs of 8+ digits, and runs of 12+ `[A-Za-z0-9_-]` mixing letters and digits (not an ISO date
 * with its hour). More than `TAINT_MAX_TOKENS_PER_RESULT` throws `TaintOverflowError`.
 */
export function extractTokens(text: string): string[] {
  const sink = new Sink(TAINT_MAX_TOKENS_PER_RESULT)
  scanText(text, sink)
  return sink.all()
}

/** A JSON number as written (`JSON.parse` would round an id past 2^53). */
class JsonNumber {
  readonly text: string
  constructor(text: string) {
    this.text = text
  }
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    // The reviver's third argument (JSON.parse source text access) keeps a number's digits exactly.
    const value: unknown = JSON.parse(text, (_k: string, v: unknown, ctx?: { source?: unknown }) =>
      typeof v === 'number' ? new JsonNumber(typeof ctx?.source === 'string' ? ctx.source : String(v)) : v,
    )
    return { ok: true, value }
  } catch {
    return { ok: false }
  }
}

const isJsonMime = (contentType: string) => {
  const mime = contentType.split(';', 1)[0]!.trim().toLowerCase()
  return mime === 'application/json' || mime.endsWith('+json')
}

const JSON_ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' }

/** A JSON text's string escapes decoded (`\n`, `\uXXXX`, ...), left to right, so `\\n` stays a backslash and an `n`. */
export function decodeJsonEscapes(s: string): string {
  if (!s.includes('\\')) return s
  return s.replace(/\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g, (_m, u: string | undefined, c: string | undefined) => (u !== undefined ? String.fromCharCode(Number.parseInt(u, 16)) : JSON_ESCAPES[c!]!))
}

/**
 * Walks a parsed JSON value (iteratively) into `sink`: every string and number leaf, and every object key. A string
 * that holds JSON is parsed and walked as its own document. `shape`: the catalogue paths of a Shopify product tool's
 * data, applied only to the document parsed from the hub answer's `result.content[].text`.
 */
function walkJson(root: unknown, sink: Sink, shape: ReadonlyMap<string, ShapeRule> | null): void {
  const stack: { v: unknown; path: string; nest: number; data: boolean }[] = [{ v: root, path: '', nest: 0, data: false }]
  while (stack.length > 0) {
    const { v, path, nest, data } = stack.pop()!
    const rule = data && shape ? shape.get(path) : undefined
    if (typeof v === 'string') {
      const head = v.trimStart()[0]
      const forms = [v]
      // A JSON string is unwrapped too: a hub tool whose data is one string answers it JSON-encoded in the content
      // text, and read as it is, an escape glues a letter onto the id after it (`\nivy@...` as `nivy@...`).
      if (head === '{' || head === '[' || head === '"') {
        const inner = nest < MAX_NESTED_JSON ? parseJson(v) : { ok: false as const }
        if (inner.ok) {
          stack.push({ v: inner.value, path: '', nest: nest + 1, data: nest === 0 && path === HUB_DATA_PATH })
          continue
        }
        // JSON that doesn't parse (a long answer cut short, or nested past the limit) is read raw and with its
        // string escapes decoded, so `\njohn@example.com` is captured as `john@example.com` too, never only as
        // `njohn@...`. Decoded again for JSON encoded inside JSON (`\\n` after one decode), up to
        // MAX_NESTED_JSON times or until nothing changes. Every form is kept (fail closed: more tokens, never fewer).
        for (let i = 0, f = v; i < MAX_NESTED_JSON; i++) {
          const next = decodeJsonEscapes(f)
          if (next === f) break
          forms.push(next)
          f = next
        }
      }
      for (const f of forms) {
        if (rule === 'text') {
          scanText(f, sink, { emailsOnly: true })
          continue
        }
        const gid = rule ? BARE_GID_RE.exec(f) : null
        if (gid && (rule as readonly string[]).includes(gid[1]!)) continue
        scanText(f, sink)
      }
    } else if (v instanceof JsonNumber) {
      scanText(v.text, sink)
    } else if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) stack.push({ v: v[i], path: `${path}[]`, nest, data })
    } else if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v)
      for (let i = entries.length - 1; i >= 0; i--) {
        const [k, x] = entries[i]!
        scanText(k, sink)
        stack.push({ v: x, path: path + keyStep(k), nest, data })
      }
    }
  }
}

/**
 * Every token a result captures. `/hub/` and `/mcp/` bodies and JSON files are parsed and walked (keys included); a
 * body that isn't JSON, and any other text file, is read as raw text. More than `max` (by default
 * `TAINT_MAX_TOKENS_PER_RESULT`; the taint store passes `FILE_TAINT_MAX_TOKENS` for a file) throws `TaintOverflowError`.
 */
export function resultTokens(body: string, source: TaintSource, max: number = TAINT_MAX_TOKENS_PER_RESULT): string[] {
  if (!body) return []
  const sink = new Sink(max)
  const json = source.route !== 'files' || isJsonMime(source.contentType) ? parseJson(body) : { ok: false as const }
  const shape = source.route === 'hub' && source.tool !== null && source.accountId === undefined ? (CATALOG_PATHS.get(source.tool) ?? null) : null
  if (json.ok) walkJson(json.value, sink, shape)
  else scanText(body, sink)
  return sink.all()
}

/** Percent-decodes valid `%XX` runs without throwing on stray `%` characters. */
function decodePercentOnce(s: string): string {
  if (!s.includes('%')) return s
  try {
    return decodeURIComponent(s)
  } catch {
    // Decode each contiguous run of `%XX` bytes independently so one malformed `%` never blocks valid encodings.
    return s.replace(/(?:%[0-9A-Fa-f]{2})+/g, run => {
      try {
        return decodeURIComponent(run)
      } catch {
        const bytes = new Uint8Array(run.length / 3)
        for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(run.slice(i * 3 + 1, i * 3 + 3), 16)
        return dec.decode(bytes)
      }
    })
  }
}

/** Two rounds of percent-decoding, preserving original case. */
export function decodePercentTwoRounds(s: string): string {
  const r1 = decodePercentOnce(s)
  return r1 === s ? r1 : decodePercentOnce(r1)
}

/** Decodes base64 or base64url (with or without `=` padding) to UTF-8; a dangling sixth-bit character is dropped. */
function decodeBase64(s: string): string | null {
  let std = s.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/')
  if (std.length % 4 === 1) std = std.slice(0, -1)
  if (std.length < 4) return null
  try {
    const bin = atob(std.padEnd(std.length + ((4 - (std.length % 4)) % 4), '='))
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return dec.decode(bytes)
  } catch {
    return null
  }
}

/** Decodes a hex string to UTF-8; an odd last digit is dropped. */
function decodeHex(s: string): string | null {
  const even = s.length % 2 === 0 ? s : s.slice(0, -1)
  if (even.length < 8) return null
  const bytes = new Uint8Array(even.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(even.slice(i * 2, i * 2 + 2), 16)
  return dec.decode(bytes)
}

/**
 * Every decoding of the base64 and hex runs in `text`, at each alignment (offset and trailing cut), then 1 and 2 rounds
 * of percent-decoding. `withBase64Url`: also scans `[A-Za-z0-9_-]` without `/`, so a `/` in an unsplit string or URL
 * path can't shift a base64url run past `maxShift`.
 */
function decodedRuns(text: string, withBase64Url = false): Set<string> {
  const out = new Set<string>()
  const seenB64 = new Set<string>()
  const seenHex = new Set<string>()
  const tryAll = (run: string, maxShift: number, decode: (s: string) => string | null, seen: Set<string>) => {
    if (seen.has(run)) return
    seen.add(run)
    for (let off = 0; off <= maxShift; off++) {
      for (let cut = 0; cut <= maxShift; cut++) {
        if (run.length - off - cut < 6) continue
        const t = decode(run.slice(off, run.length - cut))
        if (!t) continue
        out.add(t)
        const p1 = decodePercentOnce(t)
        if (p1 !== t) {
          out.add(p1)
          const p2 = decodePercentOnce(p1)
          if (p2 !== p1) out.add(p2)
        }
      }
    }
  }
  for (const m of text.matchAll(BASE64_RUN_RE)) tryAll(m[0], 3, decodeBase64, seenB64)
  if (withBase64Url) {
    for (const m of text.matchAll(BASE64URL_RUN_RE)) tryAll(m[0], 3, decodeBase64, seenB64)
  }
  for (const m of text.matchAll(HEX_RUN_RE)) tryAll(m[0], 1, decodeHex, seenHex)
  return out
}

const EMBEDDED_URL_RE = /https?:\/\/[^\s"'<>\\)\]]+/gi
const DELIMITED_URL_RE = /https?:\/\/[^\s"'<>|]+/gi
const WHITESPACE_URL_RE = /https?:\/\/\S+/gi
const TRAILING_WRAPPER_CHAR_RE = /[.,;:!?`*_~}\])"'<>|^”’]$/
const OUTER_WRAPPER_CHARS = '.,;:!?`*_~|^”’<>'
const TRAILING_WRAPPER_CHARS = '.,;:!?`*_~}])"\'<>|^”’'

/**
 * `s` without its trailing run of `chars`: one pass from the end, so a long run of dots costs its own length. (An
 * end-anchored `[...]+$` regex retries from every start of the run: quadratic.) `work`, when given, counts the
 * characters looked at.
 */
export function trimTrailingChars(s: string, chars: string, work?: { steps: number }): string {
  let end = s.length
  while (end > 0) {
    if (work) work.steps++
    if (!chars.includes(s[end - 1]!)) break
    end--
  }
  return s.slice(0, end)
}

/** Trailing wrapper characters are peeled one step at a time up to this cap so JSON closing braces survive outer parens. */
const MAX_TRAILING_PEEL = 6

function tryWalkJson(text: string, sink: Sink, nest: number): boolean {
  if (nest >= MAX_NESTED_JSON) return false
  const head = text.trimStart()[0]
  if (head !== '{' && head !== '[' && head !== '"') return false
  const inner = parseJson(text)
  if (!inner.ok) return false
  walkArgValue(inner.value, sink, nest + 1, new WeakSet())
  return true
}

function extractUrlTokensInto(url: URL, sink: Sink, nest = 0): void {
  const urlKey = `${nest}\0${url.href}`
  if (sink.seenUrls.has(urlKey)) return
  sink.seenUrls.add(urlKey)

  const segments: { raw: string; isQuery?: boolean }[] = []

  if (url.username) segments.push({ raw: url.username })
  if (url.password) segments.push({ raw: url.password })

  const host = url.hostname.replace(/\.$/, '')
  for (const label of host.split('.')) if (label) segments.push({ raw: label })
  // The labels joined: a hex run split across labels by the 63-character limit decodes whole.
  if (host.includes('.')) segments.push({ raw: host.replace(/\./g, '') })

  for (const seg of url.pathname.split('/')) if (seg) segments.push({ raw: seg })

  if (url.search.length > 1) {
    for (const pair of url.search.slice(1).split('&')) {
      if (!pair) continue
      const eq = pair.indexOf('=')
      if (eq < 0) {
        segments.push({ raw: pair, isQuery: true })
      } else {
        const k = pair.slice(0, eq)
        const v = pair.slice(eq + 1)
        if (k) segments.push({ raw: k, isQuery: true })
        if (v) segments.push({ raw: v, isQuery: true })
      }
    }
  }

  if (url.hash.length > 1) {
    // Keep `#` in one copy so `#1042` matches order names, and strip `#` in another so base64url/hex decode cleanly.
    segments.push({ raw: url.hash })
    segments.push({ raw: url.hash.slice(1) })
  }

  for (const { raw, isQuery } of segments) {
    const r1 = decodePercentOnce(raw)
    const r2 = r1 === raw ? r1 : decodePercentOnce(r1)
    const forms = new Set<string>([r1, r2])
    // In a query `+` is a space: keep both 1- and 2-round forms and their `+`-to-space variants.
    if (isQuery) {
      for (const f of [...forms]) if (f.includes('+')) forms.add(f.replace(/\+/g, ' '))
    }
    for (const form of forms) {
      scanText(form, sink, { variants: true })
      const formKey = `${nest}:0\0${form}`
      if (sink.seenForms.has(formKey)) continue
      sink.seenForms.add(formKey)
      tryWalkJson(form, sink, nest)
      // Decode before lower-casing: base64url is case-sensitive.
      for (const text of decodedRuns(form)) {
        scanText(text, sink, { variants: true })
        tryWalkJson(text, sink, nest)
      }
    }
  }
}

function scanEmbeddedUrls(text: string, sink: Sink, nest: number): void {
  const tried = new Set<string>()
  const tryOne = (candidate: string) => {
    if (!candidate || tried.has(candidate)) return
    tried.add(candidate)
    try {
      extractUrlTokensInto(new URL(candidate), sink, nest)
    } catch {
      /* malformed URL: direct text scanning still covers its components */
    }
  }
  const peelAndTry = (rawUrl: string) => {
    // Main's prose-punctuation trim (unbounded), then one-step peels from both starts, then the full trim.
    for (const start of new Set([rawUrl, trimTrailingChars(rawUrl, OUTER_WRAPPER_CHARS)])) {
      let cur = start
      tryOne(cur)
      for (let i = 0; i < MAX_TRAILING_PEEL && TRAILING_WRAPPER_CHAR_RE.test(cur); i++) {
        cur = cur.slice(0, -1)
        tryOne(cur)
      }
    }
    tryOne(trimTrailingChars(rawUrl, TRAILING_WRAPPER_CHARS))
  }
  const tryCandidate = (rawUrl: string) => {
    peelAndTry(rawUrl)
    // A URL followed by markup glued on: a Markdown label `](`, a table cell `|`, an HTML attribute end `">` / `'>`.
    for (const sep of ['](', '|', '">', "'>"]) {
      const end = rawUrl.indexOf(sep)
      if (end > 0) peelAndTry(rawUrl.slice(0, end))
    }
  }
  const whole = text.trim()
  if (/^https?:\/\//i.test(whole)) tryCandidate(whole)
  for (const re of [EMBEDDED_URL_RE, DELIMITED_URL_RE, WHITESPACE_URL_RE]) {
    for (const m of text.matchAll(re)) tryCandidate(m[0])
  }
}

/**
 * Extracts every candidate token from a URL's userinfo, host labels, path segments, query names and values, and
 * fragment. Runs 1 and 2 rounds of percent-decoding, unwraps JSON in segments, tokenizes each part as-is (with
 * adjacent-character variants), and base64url-/hex-decodes runs before lower-casing and tokenizing.
 */
export function extractUrlTokens(url: URL, maxScanBytes = MAX_SCAN_BYTES): string[] {
  const sink = new Sink(Number.POSITIVE_INFINITY, maxScanBytes)
  extractUrlTokensInto(url, sink)
  return sink.all()
}

/**
 * Scans an arbitrary tool-call argument string for every encoding the fetch check knows: raw text, 1 and 2 rounds of
 * percent-decoding (plus `+` as space), `http://`/`https://` URLs embedded anywhere in arguments or decoded strings,
 * nested JSON strings (including percent-decoded and URL-carried JSON, so JSON escapes don't glue onto tokens),
 * base64, base64url, and hex runs.
 */
function scanArgString(raw: string, sink: Sink, nest: number): void {
  if (!raw) return
  const argKey = `${nest}\0${raw}`
  if (sink.seenArgs.has(argKey)) {
    sink.charge(raw.length)
    return
  }
  sink.seenArgs.add(argKey)

  if (tryWalkJson(raw, sink, nest)) return

  const pct1 = decodePercentOnce(raw)
  const pct2 = pct1 === raw ? pct1 : decodePercentOnce(pct1)
  const forms = new Set<string>([raw, pct1, pct2])
  // A connected write's values may hold the two joiners and the two emoji style selectors,
  // which a token's characters don't include, so `ada@x.com` with a joiner inside would read as two halves. Each form
  // is read without them too (only read so: what is sent keeps them).
  for (const f of [...forms]) {
    const bare = f.replace(ALLOWED_INVISIBLE_ALL, '')
    if (bare === f) continue
    forms.add(bare)
    // A joiner inside a percent escape (`%4‍0`) hides it until the joiner is out (PR 911 delta): decode the bare form too.
    const bare1 = decodePercentOnce(bare)
    forms.add(bare1)
    forms.add(decodePercentOnce(bare1))
  }
  for (const f of [...forms]) {
    if (f.includes('+')) forms.add(f.replace(/\+/g, ' '))
  }

  for (const form of forms) {
    scanText(form, sink, { variants: true })
    const formKey = `${nest}:1\0${form}`
    if (sink.seenForms.has(formKey)) continue
    sink.seenForms.add(formKey)
    if (form !== raw) tryWalkJson(form, sink, nest)
    scanEmbeddedUrls(form, sink, nest)
    for (const decoded of decodedRuns(form, true)) {
      const variants = decoded.includes('+') ? [decoded, decoded.replace(/\+/g, ' ')] : [decoded]
      for (const candidate of variants) {
        scanText(candidate, sink, { variants: true })
        scanEmbeddedUrls(candidate, sink, nest)
        tryWalkJson(candidate, sink, nest)
      }
    }
  }
}

function walkArgValue(root: unknown, sink: Sink, nest: number, seen: WeakSet<object>): void {
  const stack: { v: unknown; nest: number }[] = [{ v: root, nest }]
  while (stack.length > 0) {
    const cur = stack.pop()!
    const v = cur.v
    if (typeof v === 'string') {
      scanArgString(v, sink, cur.nest)
    } else if (v instanceof JsonNumber) {
      scanText(v.text, sink, { variants: true })
    } else if (typeof v === 'number') {
      if (Number.isFinite(v)) scanText(String(v), sink, { variants: true })
    } else if (typeof v === 'bigint') {
      scanText(String(v), sink, { variants: true })
    } else if (Array.isArray(v)) {
      if (seen.has(v)) continue
      seen.add(v)
      for (let i = v.length - 1; i >= 0; i--) stack.push({ v: v[i], nest: cur.nest })
    } else if (v !== null && typeof v === 'object') {
      if (seen.has(v)) continue
      seen.add(v)
      const entries = Object.entries(v)
      for (let i = entries.length - 1; i >= 0; i--) {
        const [k, x] = entries[i]!
        scanArgString(k, sink, cur.nest)
        stack.push({ v: x, nest: cur.nest })
      }
    }
  }
}

/**
 * Extracts every candidate token from a tool call's arguments, bounded by `maxCandidates` and `maxScanBytes`. When
 * either ceiling is exceeded, `overflow: true` is returned instead of truncating, so callers fail closed (`leak`).
 */
export function extractArgCandidates(
  args: unknown,
  maxCandidates = MAX_ARG_CANDIDATES,
  maxScanBytes = MAX_SCAN_BYTES,
): { tokens: string[]; overflow: boolean; scanBytes: number } {
  const sink = new Sink(maxCandidates, maxScanBytes)
  try {
    walkArgValue(args, sink, 0, new WeakSet())
    return { tokens: sink.all(), overflow: false, scanBytes: sink.scanBytes }
  } catch (err) {
    if (err instanceof TaintOverflowError) return { tokens: [], overflow: true, scanBytes: sink.scanBytes }
    throw err
  }
}

/** Whether a file's content type is text-like and should be scanned for tokens when served to a session. */
export function isTextLikeContentType(contentType: string): boolean {
  const mime = contentType.split(';', 1)[0]!.trim().toLowerCase()
  return mime.startsWith('text/') || mime === 'application/json' || mime.endsWith('+json') || mime === 'application/xml' || mime.endsWith('+xml')
}

/**
 * Every candidate token of a web address an answer gives: the URL's own (`extractUrlTokens`) and, with
 * `written` (the spelling the answer used), the spelling's too, read as an argument string (`extractArgCandidates`: as it
 * is, after 1 and 2 rounds of percent-decoding, and its base64 and hex runs). The URL parser can drop part of a spelling
 * (a `..` segment), rewrite it (a number host read as an IPv4 address) or split it (a user name from its host, so an
 * email written as `name@host` is two parts); the spelling goes to the tokenizer as written, with nothing put around it
 * and nothing encoded again, so a token is found at the same depth of encoding as in a URL.
 *
 * How deep each is read (the spelling is read deeper than the URL, on purpose). The URL: each part after
 * 1 and 2 rounds of percent-decoding. The spelling: as it is and after the same 2 rounds, as an argument string, and then each
 * `http://` or `https://` address found in any of those forms is read as a URL of its own, 2 rounds again. So a token
 * percent-encoded 3 or 4 times is found when the spelling it sits in still reads as an address after 2 rounds, and not
 * otherwise; a fetch (`extractUrlTokens` alone) stops at 2. The answer check so removes a little more than a fetch
 * would refuse, never less. The two readings don't share a budget: the URL's has no candidate ceiling and
 * `MAX_SCAN_BYTES`; the spelling's has `MAX_ARG_CANDIDATES` and its own `MAX_SCAN_BYTES`, so one address costs at most
 * twice the scan ceiling. Throws `TaintOverflowError` past a scan or candidate ceiling (the caller fails closed).
 */
export function addressTokens(url: URL, written?: string): string[] {
  const tokens = extractUrlTokens(url)
  if (written === undefined) return tokens
  const spelled = extractArgCandidates(written)
  if (spelled.overflow) throw new TaintOverflowError(MAX_ARG_CANDIDATES)
  return [...tokens, ...spelled.tokens]
}
