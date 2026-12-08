// The backstop that keeps credentials out of what a trace records. The exporter builds spans from typed fields and
// never reads credential headers (the first line of defence); this catches what still rides inside a tool result, an
// error text or a request body. A hit becomes `[secret:<kind>]`. Every pattern is anchored on something a secret
// carries (a vendor prefix, a `code=` name, the JWT header, a PEM line) so ordinary text, ids (`r_...`, `t_...`),
// UUIDs, prices and URLs without secret parameters pass through untouched.

/** Values the Worker holds shorter than this are ignored: they would eat ordinary words. */
const MIN_KNOWN_LENGTH = 8
/** Nested values deeper than this are replaced by a marker rather than walked. */
const MAX_DEPTH = 64
/** The longest PEM body matched, so a stray BEGIN line can't make the scan quadratic. */
const PEM_BODY_MAX = 20_000

// A secret glued to a letter or digit is part of a longer word (`task-force` holds `sk-force`), so vendor prefixes
// need a clean left edge; `_` is allowed before them (`GITHUB_TOKEN_ghp_...`).
const EDGE = '(?<![A-Za-z0-9])'
// The characters an OAuth value can hold in a query string or form body. `]` is allowed so a value already replaced
// by a marker is consumed whole and the scrubber stays idempotent.
const OAUTH_VALUE = '[^&\\s"\'<>#\\\\,;)}]'
// A value ends on one of these, so the full stop or `!` closing a sentence ("... state=pending.") stays outside it.
const OAUTH_VALUE_END = '[A-Za-z0-9_~%+/=\\]-]'
// `code` and `state` are common words; a real authorization code or state is never shorter than this.
const SHORT_NAME_MIN = 8

interface Rule {
  re: RegExp
  to: string
}

const marker = (kind: string): string => `[secret:${kind}]`

// Order matters only where two rules can claim the same text: the most specific kind goes first.
const RULES: readonly Rule[] = [
  {
    re: new RegExp(
      `-----BEGIN [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----(?:[\\s\\S]{0,${PEM_BODY_MAX}}?-----END [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----|[A-Za-z0-9+/=\\s\\\\]{0,${PEM_BODY_MAX}})`,
      'g',
    ),
    to: marker('private_key'),
  },
  // Header and payload both start with base64url of `{"`, which is why `eyJ` is required: a bare three-part dotted
  // string is also a file name or a domain.
  { re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g, to: marker('jwt') },
  { re: new RegExp(`${EDGE}sk-ant-[A-Za-z0-9_-]{8,}`, 'g'), to: marker('anthropic') },
  // Langfuse keys are `pk-lf-<uuid>` and `sk-lf-<uuid>`.
  { re: new RegExp(`${EDGE}(?:pk|sk)-lf-[A-Za-z0-9-]{8,}`, 'g'), to: marker('api_key') },
  // OpenAI-style keys are `sk-` plus 20 or more characters (`sk-proj-...` included).
  { re: new RegExp(`${EDGE}sk-[A-Za-z0-9_-]{20,}`, 'g'), to: marker('api_key') },
  { re: new RegExp(`${EDGE}gh[pousr]_[A-Za-z0-9]{20,}`, 'g'), to: marker('api_key') },
  { re: new RegExp(`${EDGE}github_pat_[A-Za-z0-9_]{20,}`, 'g'), to: marker('api_key') },
  { re: new RegExp(`${EDGE}xox[abpors]-[A-Za-z0-9-]{8,}`, 'g'), to: marker('api_key') },
  { re: new RegExp(`${EDGE}shp(?:at|ss|ca|pa)_[A-Za-z0-9]{16,}`, 'g'), to: marker('api_key') },
  { re: new RegExp(`${EDGE}(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])`, 'g'), to: marker('api_key') },
  { re: new RegExp(`${EDGE}AIza[A-Za-z0-9_-]{35}`, 'g'), to: marker('api_key') },
  { re: new RegExp(`${EDGE}[sr]k_live_[A-Za-z0-9]{16,}`, 'g'), to: marker('api_key') },
  // `name=value` in a query string or form body. `(?<![A-Za-z0-9_-])` keeps `promo_code=` and `zip-code=` out.
  {
    re: new RegExp(
      `(?<![A-Za-z0-9_-])((?:code_verifier|access_token|refresh_token|client_secret|id_token)=)${OAUTH_VALUE}*${OAUTH_VALUE_END}`,
      'g',
    ),
    to: `$1${marker('oauth')}`,
  },
  {
    re: new RegExp(`(?<![A-Za-z0-9_-])((?:code|state)=)${OAUTH_VALUE}{${SHORT_NAME_MIN - 1},}${OAUTH_VALUE_END}`, 'g'),
    to: `$1${marker('oauth')}`,
  },
  // The same names as a JSON field, also when the JSON sits inside a string (tool results arrive that way, so the
  // quotes are backslash-escaped one or more levels).
  {
    re: /(\\*"(?:code_verifier|access_token|refresh_token|client_secret|id_token)\\*"\s*:\s*\\*")[^"\\]+/g,
    to: `$1${marker('oauth')}`,
  },
  {
    re: new RegExp(`(\\\\*"(?:code|state)\\\\*"\\s*:\\s*\\\\*")[^"\\\\]{${SHORT_NAME_MIN},}`, 'g'),
    to: `$1${marker('oauth')}`,
  },
  // An Authorization header or JSON field with its scheme: the value after the scheme is the credential.
  {
    re: /(authorization\\*["']?\s*[:=]\s*\\*["']?)(?:Bearer|Basic|Token|Digest|Negotiate)\s+[^\s"',;\\]{8,}/gi,
    to: `$1${marker('bearer')}`,
  },
  // A bare `Bearer <token>` (in a log line, an error text). "Bearer" and "Basic" are ordinary words, so a bare one
  // needs a long token that holds a digit.
  { re: /(?<![A-Za-z0-9])Bearer\s+(?=[A-Za-z0-9\-._~+/]*\d)[A-Za-z0-9\-._~+/]{16,}=*/gi, to: marker('bearer') },
]

/** `known` as the strings to find: long enough values, longest first (a value that holds another goes whole), each also percent-encoded. */
function knownNeedles(known: readonly string[]): string[] {
  const needles = new Set<string>()
  for (const value of known) {
    if (typeof value !== 'string' || value.length < MIN_KNOWN_LENGTH) continue
    needles.add(value)
    needles.add(encodeURIComponent(value))
  }
  return [...needles].sort((a, b) => b.length - a.length)
}

/** Enough for a marker to expose one more secret (a key glued to the secret before it), never an endless chase. */
const MAX_PASSES = 4

function scrubWith(text: string, needles: readonly string[]): string {
  let out = text
  // Exact values first: they are the strongest evidence, and a marker never matches a pattern below.
  for (const needle of needles) if (out.includes(needle)) out = out.split(needle).join(marker('known'))
  // Replacing one secret can give the next one a clean left edge (`sk-...eyJ...` becomes `[secret:api_key]eyJ...`), so
  // repeat until nothing changes: that also makes scrubbing idempotent.
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const before = out
    for (const { re, to } of RULES) out = out.replace(re, to)
    if (out === before) break
  }
  return out
}

/** `text` with every credential replaced by `[secret:<kind>]`; `known` is the exact secret values the Worker holds. */
export function scrubSecrets(text: string, known: readonly string[]): string {
  return scrubWith(text, knownNeedles(known))
}

const isPlainObject = (v: object): boolean => {
  const proto = Object.getPrototypeOf(v) as unknown
  return proto === Object.prototype || proto === null
}

function walk(value: unknown, needles: readonly string[], depth: number, path: WeakSet<object>): unknown {
  if (typeof value === 'string') return scrubWith(value, needles)
  if (typeof value !== 'object' || value === null) return value
  const isArray = Array.isArray(value)
  // Dates, Maps and other class instances carry no free text a tool result or an error could hold a secret in; a trace
  // input is JSON-shaped, so only arrays and plain objects are walked.
  if (!isArray && !isPlainObject(value)) return value
  if (path.has(value)) return '[circular]'
  if (depth >= MAX_DEPTH) return '[too deep]'
  path.add(value)
  try {
    if (isArray) return (value as unknown[]).map((item) => walk(item, needles, depth + 1, path))
    // `fromEntries` defines own properties, so a `__proto__` key stays data instead of changing the prototype.
    return Object.fromEntries(
      Object.keys(value).map((key) => [key, walk((value as Record<string, unknown>)[key], needles, depth + 1, path)]),
    )
  } finally {
    path.delete(value)
  }
}

/**
 * `value` with every string scrubbed (see `scrubSecrets`), walking arrays and plain objects; keys and non-string values
 * are kept. A cycle or a nesting past the depth limit becomes a marker string, and a value that throws when read
 * (a getter, a proxy) becomes `[unreadable]` whole: a trace never fails the request it describes.
 */
export function scrubDeep(value: unknown, known: readonly string[]): unknown {
  const needles = knownNeedles(known)
  try {
    return walk(value, needles, 0, new WeakSet())
  } catch {
    // A throwing getter or proxy inside the value. Dropping the whole value is the only answer that can't leak it.
    return '[unreadable]'
  }
}
