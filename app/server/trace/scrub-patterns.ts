// What the trace scrubber (scrub.ts) looks for: one pattern per kind of secret, joined into one combined pattern.
import { MARKER_SOURCE } from './scrub-marker.ts'

const ci = (word: string): string => [...word].map((c) => (/[a-z]/i.test(c) ? `[${c.toUpperCase()}${c.toLowerCase()}]` : c)).join('')
export const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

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
// With no signature at all (`header.payload`), the payload must start as a header does.
const JWT = String.raw`eyJ${SEG}{4,}\.(?:${SEG}*\.${SEG}+\.${SEG}+\.${SEG}*|${SEG}{4,}\.${SEG}*|eyJ${SEG}{4,})`

export const JWT_HERE = new RegExp(JWT, 'y')

const API_KEYS = [
  // Langfuse keys are `pk-lf-<uuid>` and `sk-lf-<uuid>`.
  '(?:pk|sk)-lf-[A-Za-z0-9-]{8,}',
  // OpenAI keys: a project, service account or admin key, or a legacy `sk-` and an unbroken run of 20+ letters and
  // digits. A SKU or a slug (`sk-1234-ABCD-blue-cotton-tee-xl`) breaks into short hyphenated words.
  'sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}',
  'sk-(?=[A-Za-z0-9]{0,100}[0-9])(?=[A-Za-z0-9]{0,100}[A-Za-z])[A-Za-z0-9]{20,}[A-Za-z0-9_-]*',
  'gh[pousr]_[A-Za-z0-9]{20,}',
  'github_pat_[A-Za-z0-9_]{20,}',
  // A Slack token. `xoxo-` with nothing but lower case words is a product name (hugs and kisses), as its tokens carry ids.
  String.raw`(?!xoxo-(?:[a-z]{1,20}-){2,8}[a-z]{1,20}(?![A-Za-z0-9_-]))xox[a-z]-[A-Za-z0-9-]{8,}`,
  'xapp-[A-Za-z0-9-]{8,}',
  'shp[a-z]{2,4}_[A-Za-z0-9]{16,}',
  '(?:AKIA|ASIA)[A-Z0-9]{16}',
  'AIza[A-Za-z0-9_-]{35}',
  '(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}',
  'whsec_[A-Za-z0-9]{16,}',
  // SendGrid, GitLab, npm, Hugging Face, Notion, WooCommerce and Klaviyo private keys.
  String.raw`SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}`,
  'glpat-[A-Za-z0-9_-]{20,}',
  '(?:npm|hf|ntn)_[A-Za-z0-9]{30,}',
  '(?:ck|cs)_[0-9a-f]{40}',
  // Stripe's publishable `pk_live_` is public, and its `_` ends the run here.
  'pk_[A-Za-z0-9]{30,}',
  // A Twilio account SID with its token; the SID alone is no secret.
  'AC[0-9a-f]{32}:[0-9a-f]{32}',
]
// Meta access tokens. `EAA` is common inside base64, where `+` or `/` can stand before it.
const META_TOKEN = 'EAA(?=[A-Za-z]{0,512}[0-9])[A-Za-z0-9]{40,}'
const GOOGLE_OAUTH = [
  String.raw`ya29\.[A-Za-z0-9_-][A-Za-z0-9_.-]{14,}[A-Za-z0-9_-]`,
  // A refresh token is `1//0...`; a JSON encoder may write the slashes as `\/`.
  String.raw`1(?:\\{0,3}/){2}0[A-Za-z0-9_-]{16,}`,
  'GOCSPX-[A-Za-z0-9_-]{16,}',
]
// `curl -u user:password` and its long forms. The whole pair goes: with Stripe's `-u sk_live_...:` the user is the key.
// Two short numbers are a `uid:gid` (`docker run -u 1000:1000`), not a user and password.
const CLI_USER = String.raw`(?:-[uU]|--(?:proxy-)?user)(?:[ \t+]{1,8}|=)\\{0,3}["']?(?<cliValue>(?![0-9]{1,5}:[0-9]{1,5}(?![^\s'"\\]))[^\s:'"\\[\]]{1,128}:[^\s'"\\]{0,256})`
// `scheme://user:password@host`: the password is the secret; the last `@` before the path ends it.
const URL_CREDENTIAL = String.raw`[A-Za-z][A-Za-z0-9+.-]{1,20}:(?:\\{0,3}/){2}[^\s/?#@:"'<>\\[\]]{0,128}:[^\s/?#"'<>\\[\]]{1,256}@`
// A token as the whole user of a web address (`https://<token>@host`). Other schemes carry real user names there.
const URL_TOKEN_USER = String.raw`${ci('http')}[Ss]?:(?:\\{0,3}/){2}(?=[A-Za-z_-]{0,255}[0-9])(?=[0-9_-]{0,255}[A-Za-z])[A-Za-z0-9_-]{20,256}@`
// `--password x`. With `=` or `:` the name pattern reads it.
const CLI_FLAG = String.raw`--(?<flag>[A-Za-z][A-Za-z0-9-]{0,63})[ \t+]{1,8}(?![ \t+=:-])`
// `mysql -pSECRET`: only after the client's own name and its flags. No flag or value holds a `[`, so a marker never
// joins a command to a `-p` it was not already joined to.
const MYSQL_PASSWORD = String.raw`(?:mysql(?:dump|admin)?|mariadb(?:-dump)?)(?:[ \t]{1,8}-(?!p)[A-Za-z0-9_.@/:=-]{0,64}(?:[ \t]{1,8}[A-Za-z0-9_.@/:][A-Za-z0-9_.@/:=-]{0,63})?){0,8}[ \t]{1,8}-p\\{0,3}["']?(?<mysqlValue>[^\s'"\\[\]]{1,128})`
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
export function source(needles: readonly string[], edges: boolean, afterKnown = false, names = true): string {
  const at = (edge: string): string => (edges ? edge : '')
  const all = [
    `(?<marker>${MARKER_SOURCE})`,
    // A known value takes the rest of the word it ends in as a hit that runs to a known value's end does (`scanHits`).
    ...(needles.length > 0 ? [`(?<known>${needles.map(escapeRe).join('|')})`] : []),
    `(?<pem>${PEM})`,
    `(?<jwt>${at(JWT_EDGE)}${JWT})`,
    `(?<anthropic>${at(EDGE)}sk-ant-[A-Za-z0-9_-]{8,})`,
    `(?<apiKey>${at(EDGE)}(?:${API_KEYS.join('|')}|${at('(?<![+/])')}${META_TOKEN}))`,
    `(?<oauthToken>${at(EDGE)}(?:${GOOGLE_OAUTH.join('|')}))`,
    `(?<urlCredential>${at(EDGE)}${URL_CREDENTIAL})`,
    `(?<urlUser>${at(EDGE)}${URL_TOKEN_USER})`,
    `(?<bareAuth>${at(EDGE)}(?:${BARE_AUTH.join('|')}))`,
    `(?<cliUser>${at(CLI_EDGE)}${CLI_USER})`,
    `(?<cliFlag>${at(CLI_EDGE)}${CLI_FLAG})`,
    `(?<mysql>${at(CLI_EDGE)}${MYSQL_PASSWORD})`,
    // Where a hit ran to the end of a known value, a name glued on may start mid-word (`...6token:`, `..._token=`). The
    // name's run is taken whole (a lookahead and its backreference, an atomic group): no shorter run can be followed by
    // a closing quote or a separator, so trying each one at every position of a long word is wasted.
    String.raw`${at(NAME_EDGE)}(?<name>${afterKnown ? '' : '-{0,2}'}(?=(?<nameRun>${afterKnown ? '[A-Za-z0-9_.-]' : '[A-Za-z]'}[A-Za-z0-9_.-]{0,63}))\k<nameRun>)(?<close>\\*["']|\])?(?<sep>[ \t+]{0,8}[:=][ \t+]{0,8})`,
  ]
  return (names ? all : all.slice(0, -1)).join('|')
}
