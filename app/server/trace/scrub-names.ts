// The trace scrubber's credential names (scrub.ts): which names hold a secret, and whether the query string or JSON
// object around a `code` or `state` makes it an OAuth one.

/** The kinds of secret a name's value is. */
export type NameKind = 'oauth' | 'bearer' | 'cookie' | 'credential'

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
export function credentialKind(name: string): NameKind | null {
  const n = norm(name)
  if (OAUTH_NAMES.has(n)) return 'oauth'
  if (n.endsWith('authorization')) return 'bearer'
  if (/cookies?$/.test(n)) return 'cookie'
  if (CURSOR_NAMES.has(n)) return null
  return n === 'pass' || CREDENTIAL_END.test(n) ? 'credential' : null
}

/**
 * Whether a name ends in one only read as itself (`pass`, `code`, `state`, `code_verifier`) without being it: then the
 * same name read from inside, ending at the same separator, reads a secret the whole name doesn't (`...Apass=`).
 * Every other kind is read by how the name ends, so a name read from inside it reads the same.
 */
export const endsInExactName = (name: string): boolean => {
  const n = norm(name)
  return n !== 'pass' && n !== 'codeverifier' && !isCodeOrState(n) && /(?:pass|code|state|codeverifier)$/.test(n)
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
export const isCodeOrState = (name: string): boolean => {
  const n = norm(name)
  return n === 'code' || n === 'state'
}
const looksRandom = (v: string): boolean =>
  v.length >= 8 && /[A-Za-z]/.test(v) && /[0-9]/.test(v) && !/\s/.test(v) && (v.length >= 16 || /[^A-Za-z0-9]/.test(v))

export function oauthContext(names: Iterable<readonly [name: string, value: unknown]>, callback: boolean): boolean {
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
export function queryHasOAuth(region: string, endsAt: (i: number) => boolean): boolean {
  for (const m of region.matchAll(OAUTH_PATH)) {
    const end = m.index + m[0].length
    if (end === region.length || '/?#'.includes(region[end]!) || endsAt(end)) return true
  }
  return oauthContext([...region.matchAll(QUERY_PARAM)].map((m) => [m[1]!, m[2]] as const), true)
}

// A key's escape run is read from its start only: a match tried at every backslash of a long run rescans the run.
const JSON_KEY = /(?<!\\)\\*["']([A-Za-z_][A-Za-z0-9_.-]{0,63})\\*["'][ \t]*:[ \t]*(?:\\*["']([^"'\\]*))?/g
export const jsonHasOAuth = (region: string): boolean => oauthContext([...region.matchAll(JSON_KEY)].map((m) => [m[1]!, m[2]] as const), false)

export const QUERY_BOUNDARY = ' \t\r\n\f\v"\'<>{}[]\\`|^'
export const JSON_BOUNDARY = '{}[]'
