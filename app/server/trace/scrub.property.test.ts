// Property tests for the trace secret scrubber (scrub.ts). Invariants, written before the code:
//  S1. whatever is right before it (a JSON escape, a percent-encoding, a `+`), whatever holds it (JSON text, JSON inside
//      JSON, a percent-encoded or form-encoded URL, an encoded URL inside an encoded URL) and however deep it sits in an
//      object, no 8-character piece of a secret survives: not the whole secret, and not a tail a short match left behind.
//      Secrets are every kind the scrubber knows: Authorization values, JWTs and JWEs, vendor keys, OAuth values (`code`
//      and `state` in an OAuth context), values named like a credential, cookies, URL passwords, PEM and PGP private keys,
//      known values;
//  S1b. an object field, header pair or `{name, value}` entry named like a credential, in any spelling, loses its value;
//  S2. text and objects without a secret, drawn from an alphabet that can't form one and from realistic ordinary pieces
//      (ids, UUIDs, hashes, prices, URLs, code, business `code` and `state` fields, token counts), come out unchanged;
//  S3. scrubbing is idempotent, also on text built from half-formed secrets, glued secrets and markers, in any container.
//  S4. a known value cut short at the end of a string (a size cap applied before the scrub) goes once 8 of its characters
//      are left, raw, percent-encoded or JSON-escaped, even when the cut splits an escape; a shared start under 8 stays.
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { HOSTILE_FRAGMENTS, hostileText } from './scrub-glued.ts'
import { scrubDeep, scrubSecrets } from './scrub.ts'

const numRuns = runs('default')

const re = (pattern: RegExp) => fc.stringMatching(pattern)
const b64u = (min: number, max: number) => re(new RegExp(`^[A-Za-z0-9_-]{${min},${max}}$`))

interface Sample {
  /** The text carrying the secret, in some realistic setting. */
  text: string
  /** Every value that must not survive, written as it appears in `text`. */
  leaks: string[]
  /** The known values the Worker would hold for this sample. */
  known: string[]
}

const sample = (text: string, leaks: string[], known: string[] = []): Sample => ({ text, leaks, known })

// A value that starts and ends with a letter or digit, so a leak check on it can't match stray punctuation.
const edged = (inner: string, min: number, max: number) =>
  re(new RegExp(`^[A-Za-z0-9][${inner}]{${min - 2},${max - 2}}[A-Za-z0-9]$`))
// A value with a digit, which the scrubber takes at any length from 6 after `name:`; `lettersValue` is taken on length.
const shapedValue = re(/^[A-Za-z0-9][A-Za-z0-9._~+/-]{4,38}[0-9]$/)
const lettersValue = re(/^[a-z]{20,40}$/)

const authSample = fc
  .tuple(
    edged('A-Za-z0-9._~+/-', 8, 40),
    fc.constantFrom('Authorization', 'authorization', 'Proxy-Authorization', 'cf-aig-authorization'),
    fc.constantFrom('Bearer', 'Basic', 'Token', 'Digest', 'ApiKey', 'AWS4-HMAC-SHA256'),
    fc.constantFrom(
      (n: string, s: string, v: string) => `${n}: ${s} ${v}`,
      (n: string, s: string, v: string) => `{"${n}":"${s} ${v}"}`,
      (n: string, s: string, v: string) => `{\\"${n}\\":\\"${s} ${v}\\"}`,
      (n: string, s: string, v: string) => `${n} = ${s} ${v}`,
      (n: string, s: string, v: string) => `${n}=${s} ${v}`,
      // A Java map, as a vendor's error text prints its request headers.
      (n: string, s: string, v: string) => `{${n}=${s} ${v}, Accept=*/*}`,
      (n: string, s: string, v: string) => `"${n}": ${s} ${v}`,
      (n: string, _s: string, v: string) => `${n}: Digest username="a", nonce="n1", response="${v}"\nHost: x`,
      (n: string, _s: string, v: string) => `${n}: AWS4-HMAC-SHA256 Credential=AKID/2026/us/s3, SignedHeaders=host, Signature=${v}`,
    ),
  )
  .map(([value, name, scheme, wrap]) => sample(wrap(name, scheme, value), [value]))

// A scheme word of a vendor's own (`Klaviyo-API-Key`, `Bot`), which no list can hold. The value has a digit: a lone
// lowercase word after an unknown word is prose.
const unlistedAuthSample = fc
  .tuple(
    shapedValue,
    fc.constantFrom('Authorization', 'authorization', 'Proxy-Authorization'),
    re(/^[A-Z][A-Za-z]{2,9}(-[A-Za-z]{2,8}){0,2}$/),
    fc.constantFrom(
      (n: string, s: string, v: string) => `${n}: ${s} ${v}`,
      (n: string, s: string, v: string) => `${n}=${s} ${v}`,
      (n: string, s: string, v: string) => `{${n}=${s} ${v}, Accept=*/*}`,
      (n: string, s: string, v: string) => `"${n}": ${s} ${v}`,
    ),
  )
  .map(([value, name, scheme, wrap]) => sample(wrap(name, scheme, value), [value]))

const bareBearerSample = re(/^[A-Za-z0-9]{8,20}[0-9][A-Za-z0-9]{8,20}$/).map((v) => sample(`retry with Bearer ${v} failed`, [v]))

const jwtSample = fc
  .tuple(
    b64u(4, 40),
    b64u(4, 40),
    b64u(0, 43),
    fc.boolean(),
    fc.constantFrom((j: string) => j, (j: string) => `Cf-Access-Jwt-Assertion: ${j}`, (j: string) => `{"jwt":"${j}"}`),
  )
  .map(([h, p, s, jwe, wrap]) => {
    // A JWE has five parts; in `dir` mode its key part is empty.
    const token = jwe ? `eyJ${h}..${p}.${p}${s}.${s}` : `eyJ${h}.${p}.${s}`
    return sample(wrap(token), [token])
  })

// Real keys are `sk-ant-api03-` and about a hundred characters, longer than the generator's small-biased lengths reach.
const anthropicKey = fc.oneof(b64u(8, 90), b64u(93, 93).map((k) => `api03-${k}AA`))
const anthropicSample = anthropicKey.map((k) => sample(`ANTHROPIC key sk-ant-${k} rotated`, [`sk-ant-${k}`]))

const vendorKey = fc.oneof(
  // OpenAI keys: a project, service account or admin key, or a legacy key's unbroken run of letters and digits.
  re(/^sk-(proj|svcacct|admin)-[A-Za-z0-9_-]{20,80}$/),
  fc.tuple(re(/^[A-Za-z0-9]{9,29}$/), re(/^[A-Za-z0-9]{9,29}$/)).map(([a, b]) => `sk-${a}Q7${b}`),
  fc.tuple(fc.constantFrom('pk', 'sk'), fc.uuid()).map(([p, u]) => `${p}-lf-${u}`),
  re(/^gh[pousr]_[A-Za-z0-9]{20,40}$/),
  re(/^github_pat_[A-Za-z0-9_]{20,60}$/),
  re(/^xox[a-z]-[A-Za-z0-9-]{8,40}$/),
  re(/^xapp-[A-Za-z0-9-]{8,40}$/),
  re(/^shp[a-z]{2,4}_[A-Za-z0-9]{16,40}$/),
  re(/^(AKIA|ASIA)[A-Z0-9]{16}$/),
  re(/^AIza[A-Za-z0-9_-]{35}$/),
  re(/^[sr]k_(live|test)_[A-Za-z0-9]{16,40}$/),
  re(/^whsec_[A-Za-z0-9]{16,40}$/),
  re(/^ya29\.[A-Za-z0-9_-]{16,60}$/),
  re(/^1\/\/0[A-Za-z0-9_-]{16,60}$/),
  re(/^GOCSPX-[A-Za-z0-9_-]{16,40}$/),
)
const apiKeySample = fc
  .tuple(vendorKey, fc.constantFrom((k: string) => ` ${k} `, (k: string) => `{"api_key":"${k}"}`, (k: string) => `X-Token: ${k}`, (k: string) => `GITHUB_TOKEN=${k}`))
  .map(([key, wrap]) => sample(wrap(key), [key]))

// The OAuth names, in the spellings a provider or a client library writes.
const OAUTH_NAMES = ['access_token', 'refresh_token', 'id_token', 'client_secret', 'code_verifier', 'ACCESS_TOKEN', 'accessToken', 'refresh-token', 'clientSecret']
const ANY_PLACE = [
  (n: string, v: string) => `GET /cb?${n}=${v}&scope=read`,
  (n: string, v: string) => `grant_type=authorization_code&${n}=${v}`,
  (n: string, v: string) => `{"${n}": "${v}", "ok": true}`,
  (n: string, v: string) => `{\\"${n}\\":\\"${v}\\",\\"ok\\":true}`,
  (n: string, v: string) => `{\\\\\\"${n}\\\\\\":\\\\\\"${v}\\\\\\"}`,
  (n: string, v: string) => `{'${n}': '${v}'}`,
]
// `code` and `state` are secrets only in an OAuth context.
const OAUTH_PLACE = [
  (n: string, v: string) => `GET /api/connect/callback?${n}=${v}&scope=read`,
  (n: string, v: string) => `grant_type=authorization_code&redirect_uri=https%3A%2F%2Fa.example%2Fcb&${n}=${v}`,
  (n: string, v: string) => `{"client_id": "app", "${n}": "${v}"}`,
  (n: string, v: string) => `{\\"redirect_uri\\":\\"https://a.example\\",\\"${n}\\":\\"${v}\\"}`,
]
const oauthValue = edged('A-Za-z0-9._~%+/-', 8, 60)
const oauthSample = fc.oneof(
  fc.tuple(fc.constantFrom(...OAUTH_NAMES), oauthValue, fc.constantFrom(...ANY_PLACE)),
  fc.tuple(fc.constantFrom('code', 'state'), oauthValue, fc.constantFrom(...OAUTH_PLACE)),
).map(([name, value, wrap]) => sample(wrap(name, value), [value]))

const CREDENTIAL_NAMES = [
  'password', 'PASSWORD', 'db_password', 'passwd', 'api_key', 'apiKey', 'x-api-key', 'X-Shopify-Access-Token',
  'aws_secret_access_key', 'AWS_SESSION_TOKEN', 'privateKey', 'webhook_secret', 'Session-Token', 'auth_token',
]
const credentialSample = fc
  .tuple(
    fc.constantFrom(...CREDENTIAL_NAMES),
    shapedValue,
    fc.constantFrom(
      (n: string, v: string) => `${n}=${v}`,
      (n: string, v: string) => `?a=1&${n}=${v}&b=2`,
      (n: string, v: string) => `${n}: ${v}`,
      (n: string, v: string) => `${n} = ${v}`,
      (n: string, v: string) => `{"${n}": "${v}"}`,
      (n: string, v: string) => `{\\"${n}\\":\\"${v}\\"}`,
      (n: string, v: string) => `{'${n}': '${v}'}`,
      (n: string, v: string) => `${n}="${v}"`,
      (n: string, v: string) => `--${n}=${v}`,
      (_n: string, v: string) => `curl -u admin:${v} https://a.example`,
      (_n: string, v: string) => `curl --user="admin:${v}" https://a.example`,
    ),
  )
  .map(([name, value, wrap]) => sample(wrap(name, value), [value]))

const lettersSample = fc
  .tuple(
    lettersValue,
    fc.oneof(
      fc.tuple(fc.constantFrom(...CREDENTIAL_NAMES), fc.constantFrom(': ', ' = ')).map(([name, sep]) => `${name}${sep}`),
      fc.constantFrom('--password ', '--token ', '--api-key ', '--client-secret '),
    ),
  )
  .map(([value, head]) => sample(`${head}${value}`, [value]))

const cookieSample = fc
  .tuple(edged('A-Za-z0-9._~+/-', 8, 40), fc.constantFrom((v: string) => `Cookie: sid=${v}; theme=dark`, (v: string) => `Set-Cookie: id=${v}; Secure; HttpOnly`, (v: string) => `{"cookie":"sid=${v}"}`))
  .map(([value, wrap]) => sample(wrap(value), [value]))

const urlCredentialSample = fc
  .tuple(re(/^[A-Za-z0-9._~!$*+-]{8,30}$/), fc.constantFrom('postgres://admin:', 'https://u:', 'redis://:'))
  .map(([password, head]) => sample(`connect ${head}${password}@db.example.com/x now`, [password]))

const privateKeySample = fc
  .tuple(
    fc.array(re(/^[A-Za-z0-9+/]{64}$/), { minLength: 1, maxLength: 4 }),
    fc.constantFrom('RSA PRIVATE KEY', 'PRIVATE KEY', 'EC PRIVATE KEY', 'OPENSSH PRIVATE KEY', 'ENCRYPTED PRIVATE KEY', 'PGP PRIVATE KEY BLOCK'),
    fc.constantFrom('whole', 'escaped', 'truncated', 'truncatedCrlf', 'encrypted'),
  )
  .map(([lines, label, form]) => {
    const head = `-----BEGIN ${label}-----`
    const tail = `-----END ${label}-----`
    // An encrypted PEM and a PGP block carry header lines before the body.
    const headers = form === 'encrypted' ? 'Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF\nVersion: GnuPG v2\n\n' : ''
    const body = `${headers}${lines.join('\n')}`
    const text =
      form === 'escaped' ? JSON.stringify(`${head}\n${body}\n${tail}`)
      : form === 'truncated' ? `${head}\\n${body.replaceAll('\n', '\\n')}`
      // The same file from a Windows tool or an HTTP body, cut before its END line.
      : form === 'truncatedCrlf' ? `${head}\n${body}`.replaceAll('\n', '\r\n')
      : form === 'encrypted' ? `${head}\n${body}`
      : `${head}\n${body}\n${tail}`
    return sample(text, lines)
  })

const knownSample = fc
  // The `K#` start keeps a value from being a piece of a kept key ("structor" is in "constructor"): keys aren't scrubbed.
  .tuple(re(/^K#[A-Za-z0-9!#$%^*()_+. "\\-]{6,38}$/), fc.constantFrom('raw', 'percent', 'lower', 'form', 'json'))
  .map(([value, form]) => {
    const encoded = encodeURIComponent(value)
    const shown =
      form === 'percent' ? encoded
      : form === 'lower' ? encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())
      : form === 'form' ? encoded.replaceAll('%20', '+')
      : form === 'json' ? JSON.stringify(value).slice(1, -1)
      : value
    return sample(`my store said ${shown} twice: ${shown}`, [shown], [value])
  })

const secretSample = fc.oneof(
  authSample, unlistedAuthSample, bareBearerSample, jwtSample, anthropicSample, apiKeySample, oauthSample, credentialSample, lettersSample, cookieSample,
  urlCredentialSample, privateKeySample, knownSample,
)

// Text around a secret, and what may sit right before it: nothing, a space, a JSON escape, a percent-encoding or a `+`.
// A secret glued to a letter is part of a longer word, which the scrubber leaves alone on purpose.
const around = re(/^[a-zA-Z0-9 .,!?()\n]{0,30}$/)
const lead = fc.constantFrom(' ', '\n', '\\n', '\\t', '\\"', '\\/', '\\u0020', '%3D', '%26', '%2F', '%20', '+')

// The containers a trace's text arrives in, each a character-by-character encoding, so a leak is looked for in the same
// encoding as the text around it.
const CONTAINERS: readonly { name: string; wrap: (t: string) => string; encode: (t: string) => string }[] = [
  { name: 'plain', wrap: (t) => t, encode: (t) => t },
  { name: 'JSON string', wrap: (t) => JSON.stringify(`x\n${t}`), encode: (t) => JSON.stringify(t).slice(1, -1) },
  { name: 'JSON in JSON', wrap: (t) => JSON.stringify(JSON.stringify({ log: t })), encode: (t) => JSON.stringify(JSON.stringify(t).slice(1, -1)).slice(1, -1) },
  { name: 'encoded URL', wrap: (t) => `/go?next=${encodeURIComponent(t)}`, encode: encodeURIComponent },
  { name: 'form body', wrap: (t) => `a=1&b=${encodeURIComponent(t).replaceAll('%20', '+')}`, encode: (t) => encodeURIComponent(t).replaceAll('%20', '+') },
  { name: 'URL in a URL', wrap: (t) => `/go?next=${encodeURIComponent(`/in?x=${encodeURIComponent(t)}`)}`, encode: (t) => encodeURIComponent(encodeURIComponent(t)) },
]

const PIECE = 8
/**
 * Each `PIECE`-character piece of `leak` that is found in `out` but not in `outside` (the scrubber's input with the
 * leak cut out: a piece the surrounding text also holds isn't the secret's).
 */
function survivingPieces(out: string, leak: string, outside: string): string[] {
  const pieces = leak.length <= PIECE ? [leak] : Array.from({ length: leak.length - PIECE + 1 }, (_, i) => leak.slice(i, i + PIECE))
  return pieces.filter((piece) => out.includes(piece) && !outside.includes(piece))
}

const keyArb = fc.oneof(fc.constantFrom('__proto__', 'constructor', 'toString', 'junk', 'a'), fc.string({ maxLength: 6 }))
const stepsArb = fc.array(
  fc.record({ container: fc.constantFrom('array', 'object'), key: keyArb, junk: fc.jsonValue({ maxDepth: 2 }) }),
  { maxLength: 6 },
)

function nest(leaf: unknown, steps: readonly { container: string; key: string; junk: unknown }[]): unknown {
  let node = leaf
  for (const { container, key, junk } of steps) {
    node = container === 'array' ? [junk, node] : Object.fromEntries([['junk', junk], [key, node]])
  }
  return node
}

type Part = [before: string, lead: string, sample: Sample, after: string]
/**
 * Whether no secret is also ordinary text in the input (a password drawn as `toString` beside the word `toString`): a
 * leak is looked for everywhere, so a secret that is also the text around it can't be told from a survivor.
 */
const secretsOnlyAsSecrets = (parts: readonly Part[]): boolean => {
  const leaks = parts.flatMap(([, , s]) => s.leaks)
  const ordinary = parts.map(([before, edge, s, after]) => `${before}${edge}${leaks.reduce((t, l) => t.split(l).join('\u0000'), s.text)} ${after}`).join('\n')
  return leaks.every((leak) => !ordinary.includes(leak))
}

test.prop(
  [
    fc.array(fc.tuple(around, lead, secretSample, around), { minLength: 1, maxLength: 4 }).filter(secretsOnlyAsSecrets),
    fc.constantFrom(...CONTAINERS),
    stepsArb,
    fc.array(fc.stringMatching(/^[a-z0-9]{0,7}$/), { maxLength: 3 }),
  ],
  { numRuns },
)('S1: no piece of a secret survives, whatever is before it, whatever holds it, however deep it sits', (parts, container, steps, shortKnown) => {
  const known = [...parts.flatMap(([, , s]) => s.known), ...shortKnown]
  const raw = parts.map(([before, edge, s, after]) => `${before}${edge}${s.text} ${after}`).join('\n')
  const text = container.wrap(raw)
  const out = scrubSecrets(text, known)
  const deep = JSON.stringify(scrubDeep(nest([text], steps), known))
  for (const leak of parts.flatMap(([, , s]) => s.leaks)) {
    const shown = container.encode(leak)
    const outside = text.split(shown).join('\u0000')
    expect(survivingPieces(out, shown, outside), `${container.name}: ${leak} survived in ${out}`).toEqual([])
    const shownInJson = JSON.stringify(shown).slice(1, -1)
    const deepOutside = JSON.stringify(nest([outside], steps))
    expect(survivingPieces(deep, shownInJson, deepOutside), `${container.name}, deep: ${leak} survived in ${deep}`).toEqual([])
  }
})

// Credential names in the spellings APIs use: snake, kebab, camel, upper.
const credentialName = fc
  .tuple(
    fc.constantFrom(
      ['password'], ['passwd'], ['api', 'key'], ['access', 'token'], ['refresh', 'token'], ['id', 'token'], ['client', 'secret'],
      ['code', 'verifier'], ['secret'], ['private', 'key'], ['session', 'token'], ['authorization'], ['proxy', 'authorization'],
      ['cookie'], ['set', 'cookie'], ['x', 'api', 'key'], ['aws', 'secret', 'access', 'key'], ['webhook', 'secret'], ['auth', 'token'],
      ['session', 'id'], ['phpsessid'], ['jsessionid'], ['passphrase'], ['signing', 'key'],
    ),
    fc.constantFrom('snake', 'kebab', 'camel', 'upper', 'title'),
  )
  .map(([words, style]) =>
    style === 'snake' ? words.join('_')
    : style === 'kebab' ? words.join('-')
    : style === 'upper' ? words.join('_').toUpperCase()
    : style === 'title' ? words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join('-')
    : words.map((w, i) => (i === 0 ? w : w[0]!.toUpperCase() + w.slice(1))).join(''),
  )
const fieldValue = re(/^[A-Za-z0-9 !#$%&()*+,./:;<=>?@^_{|}~-]{8,40}$/)
const credentialField = fc.tuple(credentialName, fieldValue, fc.constantFrom('field', 'pair', 'entry', 'oauth')).map(([name, value, shape]) => ({
  value,
  node:
    shape === 'pair' ? [name, value]
    : shape === 'entry' ? { name, value, note: 'x' }
    : shape === 'oauth' ? { client_id: 'app', code: value }
    : { [name]: value, note: 'x' },
}))

test.prop([fc.array(credentialField, { minLength: 1, maxLength: 4 }), stepsArb], { numRuns })(
  'S1b: a field, a header pair or an entry named like a credential loses its value, in any spelling',
  (fields, steps) => {
    const input = nest(fields.map((f) => f.node), steps)
    const out = JSON.stringify(scrubDeep(input, []))
    const outside = JSON.stringify(nest(fields.map(() => null), steps))
    for (const { value } of fields) expect(survivingPieces(out, JSON.stringify(value).slice(1, -1), outside), `${value} survived in ${out}`).toEqual([])
  },
)

// Ordinary pieces a trace carries. None may hold an uppercase Q, X or Z, which the second test's known values use.
const ordinaryPiece = fc.oneof(
  fc.uuid(),
  re(/^[0-9a-f]{6,64}$/),
  re(/^r_[0-9a-z]{6,26}$/),
  re(/^t_[0-9a-z]{6,26}$/),
  re(/^[mc]_[0-9A-Za-z]{6,26}$/).map((s) => s.replace(/[QXZ]/g, 'k')),
  fc.tuple(fc.integer({ min: 0, max: 99999 }), fc.integer({ min: 0, max: 99 })).map(([a, b]) => `$${a}.${String(b).padStart(2, '0')}`),
  fc
    .tuple(fc.domain(), re(/^[a-z]{1,8}(-[a-z]{1,8}){0,2}$/), fc.integer({ min: 1, max: 99 }))
    .map(([host, path, n]) => `https://${host}/${path}?page=${n}&q=${path}#top`)
    // A host or path drawn as a vendor key (`xoxa-a-aaaaaa`, `xapp-aa-aaaaa`, `sk-ant-aaaaaaaa`) is a secret, not ordinary.
    .filter((url) => !/(?:^|[^A-Za-z0-9])(?:xox[a-z]-|xapp-|sk-|pk-|ya29\.)/.test(url)),
  fc.constantFrom(
    'code=200', 'state=open', 'state=pending', '?code=404&state=ok', 'const code = 1', 'if (state === "open") {}',
    'task-force', 'risk-adjusted', 'ask-me-anything', 'desk-lamp-with-a-very-long-descriptive-name',
    'Basic plan', 'Basic information', 'Bearer of news', 'Bearer token', 'Authorization: required for all requests', 'authorization header',
    'a.b.c', 'file.name.ext', 'v1.2.3', 'www.example.co.uk', 'promo_code=SUMMER2026', 'zip-code=90210', 'barcode=1234567890123',
    'eyJ', 'sk-', 'ghp_', 'xoxb-', 'AKIA', 'AIza', 'pk-lf', 'shpat', 'client_secret', 'access_token', '2026-12-08', '#1042',
    '-----BEGIN CERTIFICATE-----', 'sk-ant', 'github_pat', 'sk_live', 'refresh token expired', 'id_token missing',
    // Business fields that share a name with an OAuth parameter, and counts named like a token.
    '{"code":"ACCESS_DENIED"}', '{"errors":[{"message":"Access denied","extensions":{"code":"ACCESS_DENIED"}}]}',
    '{"code":"invalid_grant","error_description":"Bad"}', '{"code":"ECONNRESET"}', '{"discount_code":{"code":"SUMMERSALE10"}}',
    '{"state":"California"}', '{"state":"CANCELLED"}', 'GET /orders?state=fulfilled&limit=50', 'GET /orders?code=SUMMERSALE10&state=open',
    'max_tokens=1024', '{"max_tokens":1024,"input_tokens":12,"tokens_used":5,"token_count":3}', '{"next_page_token":"abc"}',
    'sk-blue-cotton-shirt-large', 'sk-1234-ABCD-blue-cotton-tee-xl', 'sk-2026-SUMMER-Linen-Shirt-L', 'password: required',
    'token: missing', '{"password":null}', 'x-api-key: required', 'sort -u file.txt',
    '{"discount":{"code":"WELCOME10ABCD1234","state":"active"}}', '{"code":"GIFT2026ABCDEFGH1234","state":"redeemed"}',
    'https://shop.example.com/search?q=50%25%20off&sort=price', 'http://localhost:8080/path',
  ),
  re(/^[a-z]{1,12}$/),
)
const ordinaryText = fc
  .array(fc.tuple(ordinaryPiece, fc.constantFrom(' ', '\n', ', ', '. ', '; ')), { maxLength: 12 })
  .map((pairs) => pairs.map(([piece, sep]) => piece + sep).join(''))
// An alphabet with no `=`, `:`, `-`, `_` or uppercase letter: no prefix, name or header needs fewer.
const plainAlphabet = re(/^[a-z0-9 .,!?\n#$%/()]{0,200}$/)

const businessObject = fc.dictionary(
  fc.constantFrom('code', 'state', 'status', 'max_tokens', 'input_tokens', 'tokens_used', 'token_count', 'next_page_token', 'id', 'note', 'message'),
  fc.oneof(fc.constantFrom('ACCESS_DENIED', 'SUMMERSALE10', '200', 'ECONNRESET', 'invalid_grant', 'California', 'open', 'fulfilled'), fc.integer(), ordinaryText),
)

test.prop(
  [fc.oneof(ordinaryText, plainAlphabet), re(/^[QXZ]{8,12}$/), fc.boolean(), businessObject],
  { numRuns },
)('S2: text and objects without a secret come out unchanged', (text, knownValue, asDeep, business) => {
  const known = [knownValue, 'short']
  expect(scrubSecrets(text, known)).toBe(text)
  if (asDeep) expect(scrubDeep({ a: [text, { b: text }], n: 1, business }, known)).toEqual({ a: [text, { b: text }], n: 1, business })
})

const halfFormed = fc.constantFrom(
  'code=', 'state=', 'Bearer ', 'Authorization: ', 'authorization:"Basic ', 'sk-', 'sk-ant-', 'ghp_', 'eyJ', 'eyJabcd.eyJabcd.',
  '-----BEGIN PRIVATE KEY-----', '-----END PRIVATE KEY-----', '"access_token":"', '\\"id_token\\":\\"', 'access_token=',
  'password: ', 'Cookie: ', 'https://u:', '%3D', '%26', '%25', '\\n', '\\"', 'redirect_uri=', '/callback?',
  'auth=', 'tokens: ', 'sig=', 'STRIPE_KEY=', 'pwd=', '--token ', '--password ', 'mysql -p', 'cookie=', '; a=', 'Authorization: Bearer\n', 'https://', '@',
  '[secret:oauth]', '[secret:jwt]', '[secret:bearer]', '[secret:known]', '[secret:', ']', '[', 'AKIA', 'xoxb-', 'shpat_', '&', '=', '"', '\\', ',',
)
const messy = fc
  .tuple(
    fc.array(fc.oneof(halfFormed, secretSample.map((s) => s.text), re(/^[a-zA-Z0-9 =&:"'\\[\]._~%+/\n-]{0,20}$/)), { maxLength: 14 }),
    fc.constantFrom(...CONTAINERS),
  )
  .map(([pieces, container]) => container.wrap(pieces.join('')))

test.prop([messy, fc.array(re(/^[A-Za-z0-9]{8,14}$/), { maxLength: 2 })], { numRuns })('S3: scrubbing twice is scrubbing once', (text, known) => {
  const once = scrubSecrets(text, known)
  expect(scrubSecrets(once, known)).toBe(once)
  const deep = scrubDeep({ k: [text, { n: text }], password: text, pair: ['authorization', text] }, known)
  expect(scrubDeep(deep, known)).toEqual(deep)
})

// A known value may hold `%XX` of its own: decoded with the text, its cut reads shorter in the decoded text than written.
const cutKnown = fc.tuple(
  re(/^K#[A-Za-z0-9!#$%^*()_+. "\\-]{6,38}$/),
  fc.constantFrom('raw', 'percent', 'lower', 'form', 'json'),
  around,
  fc.constantFrom('', ' ', '\n', '\\n', '\\"', '%3D', '%20', '+'),
)
const shownAs = (value: string, form: string): string => {
  const encoded = encodeURIComponent(value)
  return form === 'percent' ? encoded
    : form === 'lower' ? encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())
    : form === 'form' ? encoded.replaceAll('%20', '+')
    : form === 'json' ? JSON.stringify(value).slice(1, -1)
    : value
}
/** How many of the value's characters a cut piece of its shown form still carries (a split escape carries none). */
const carried = (piece: string, form: string): number =>
  form === 'raw' ? piece.length
  : form === 'json' ? (JSON.parse(`"${piece.replace(/(?<!\\)((?:\\\\)*)\\(?:u[0-9a-fA-F]{0,3})?$/, '$1')}"`) as string).length
  : decodeURIComponent(piece.replace(/%[0-9A-Fa-f]?$/, '').replaceAll('+', ' ')).length

test.prop([cutKnown], { numRuns })('S4: a known value cut at the end of a string goes once 8 of its characters are left', ([value, form, before, lead]) => {
  const shown = shownAs(value, form)
  for (let cut = PIECE; cut <= shown.length; cut++) {
    const piece = shown.slice(0, cut)
    const out = scrubSecrets(`${before}${lead}${piece}`, [value])
    if (carried(piece, form) >= PIECE) expect(out, `${form} cut at ${cut}`).toBe(`${before}${lead}[secret:known]`)
    expect(survivingPieces(out, value, `${before}${lead}`), `${form} cut at ${cut}: ${out}`).toEqual([])
  }
})

test.prop([plainAlphabet, re(/^[QXZ]{8,14}$/), fc.integer({ min: 1, max: PIECE - 1 })], { numRuns })(
  'S4b: text ending in a start it shares with a known value, under 8 characters, is kept',
  (text, value, length) => {
    const shared = `${text}${value.slice(0, length)}`
    expect(scrubSecrets(shared, [value])).toBe(shared)
  },
)

const FRAGMENT_PAIR = fc.tuple(fc.constantFrom(...HOSTILE_FRAGMENTS), fc.constantFrom(...HOSTILE_FRAGMENTS))
const PAIR_KNOWN = ['known-value-123', 'another known value']
test.prop([FRAGMENT_PAIR], { numRuns })('S5: a pair of hostile fragments glued and repeated scrubs once', ([a, b]) => {
  const text = hostileText(`${a}${b}`, 20_000)
  const once = scrubSecrets(text, PAIR_KNOWN)
  expect(scrubSecrets(once, PAIR_KNOWN), JSON.stringify([a, b])).toBe(once)
})
