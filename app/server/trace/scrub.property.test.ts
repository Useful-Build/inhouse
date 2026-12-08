// Property tests for the trace secret scrubber (scrub.ts). Invariants, written before the code:
//  S1. whatever surrounds it and however deep it sits in JSON, a secret of any kind (Authorization value, JWT, Anthropic
//      or vendor key, OAuth value in a query string, form body or JSON field, PEM private key, a known value) never
//      comes out;
//  S2. text that holds no secret, drawn from an alphabet that can't form one and from realistic ordinary pieces (ids,
//      UUIDs, hashes, prices, URLs, code, words that look like a prefix), comes out unchanged;
//  S3. scrubbing is idempotent, also on text built from half-formed secrets and markers.
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { scrubDeep, scrubSecrets } from './scrub.ts'

const numRuns = runs('default')

const re = (pattern: RegExp) => fc.stringMatching(pattern)
const b64u = (min: number, max: number) => re(new RegExp(`^[A-Za-z0-9_-]{${min},${max}}$`))

interface Sample {
  /** The text carrying the secret, in some realistic setting. */
  text: string
  /** Every piece of the secret that must not survive. */
  leaks: string[]
  /** The known values the Worker would hold for this sample. */
  known: string[]
}

const sample = (text: string, leaks: string[], known: string[] = []): Sample => ({ text, leaks, known })

// A value that starts and ends with a letter or digit, so a leak check on it can't match stray punctuation.
const edged = (inner: string, min: number, max: number) =>
  re(new RegExp(`^[A-Za-z0-9][${inner}]{${min - 2},${max - 2}}[A-Za-z0-9]$`))

const bearerSample = fc
  .tuple(edged('A-Za-z0-9._~+/-', 8, 40), fc.constantFrom('Bearer', 'Basic', 'Token'), fc.constantFrom(
    (s: string, v: string) => `Authorization: ${s} ${v}`,
    (s: string, v: string) => `{"authorization":"${s} ${v}"}`,
    (s: string, v: string) => `{\\"Authorization\\":\\"${s} ${v}\\"}`,
    (s: string, v: string) => `authorization = ${s} ${v}`,
  ))
  .map(([value, scheme, wrap]) => sample(wrap(scheme, value), [value]))

const bareBearerSample = re(/^[A-Za-z0-9]{8,20}[0-9][A-Za-z0-9]{8,20}$/).map((v) => sample(`retry with Bearer ${v} failed`, [v]))

const jwtSample = fc
  .tuple(b64u(4, 40), b64u(4, 40), b64u(0, 43), fc.constantFrom((j: string) => j, (j: string) => `Cf-Access-Jwt-Assertion: ${j}`, (j: string) => `{"jwt":"${j}"}`))
  .map(([h, p, s, wrap]) => {
    const jwt = `eyJ${h}.${p}.${s}`
    return sample(wrap(jwt), [jwt])
  })

const anthropicSample = b64u(8, 90).map((k) => sample(`ANTHROPIC key sk-ant-${k} rotated`, [`sk-ant-${k}`]))

const vendorKey = fc.oneof(
  re(/^sk-[A-Za-z0-9_-]{20,60}$/),
  fc.tuple(fc.constantFrom('pk', 'sk'), re(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)).map(([p, u]) => `${p}-lf-${u}`),
  re(/^gh[pousr]_[A-Za-z0-9]{20,40}$/),
  re(/^github_pat_[A-Za-z0-9_]{20,60}$/),
  re(/^xox[abpors]-[A-Za-z0-9-]{8,40}$/),
  re(/^shp(at|ss|ca|pa)_[A-Za-z0-9]{16,40}$/),
  re(/^(AKIA|ASIA)[A-Z0-9]{16}$/),
  re(/^AIza[A-Za-z0-9_-]{35}$/),
  re(/^[sr]k_live_[A-Za-z0-9]{16,40}$/),
)
const apiKeySample = fc
  .tuple(vendorKey, fc.constantFrom((k: string) => ` ${k} `, (k: string) => `{"api_key":"${k}"}`, (k: string) => `X-Token: ${k}`, (k: string) => `GITHUB_TOKEN=${k}`))
  .map(([key, wrap]) => sample(wrap(key), [key]))

const OAUTH_NAMES = ['code', 'state', 'code_verifier', 'access_token', 'refresh_token', 'client_secret', 'id_token'] as const
const oauthSample = fc
  .tuple(
    fc.constantFrom(...OAUTH_NAMES),
    edged('A-Za-z0-9._~%+/-', 8, 60),
    fc.constantFrom(
      (n: string, v: string) => `GET /cb?${n}=${v}&scope=read`,
      (n: string, v: string) => `grant_type=authorization_code&${n}=${v}`,
      (n: string, v: string) => `{"${n}": "${v}", "ok": true}`,
      (n: string, v: string) => `{\\"${n}\\":\\"${v}\\",\\"ok\\":true}`,
      (n: string, v: string) => `{\\\\\\"${n}\\\\\\":\\\\\\"${v}\\\\\\"}`,
    ),
  )
  .map(([name, value, wrap]) => sample(wrap(name, value), [value]))

const privateKeySample = fc
  .tuple(
    fc.array(re(/^[A-Za-z0-9+/]{64}$/), { minLength: 1, maxLength: 4 }),
    fc.constantFrom('RSA PRIVATE KEY', 'PRIVATE KEY', 'EC PRIVATE KEY', 'OPENSSH PRIVATE KEY', 'ENCRYPTED PRIVATE KEY'),
    fc.constantFrom('whole', 'escaped', 'truncated'),
  )
  .map(([lines, label, form]) => {
    const head = `-----BEGIN ${label}-----`
    const tail = `-----END ${label}-----`
    const text =
      form === 'whole' ? `${head}\n${lines.join('\n')}\n${tail}`
      : form === 'escaped' ? JSON.stringify(`${head}\n${lines.join('\n')}\n${tail}`)
      : `${head}\\n${lines.join('\\n')}`
    return sample(text, lines)
  })

const knownSample = fc
  // The `K#` start keeps a value from being a piece of a kept key ("structor" is in "constructor"): keys aren't scrubbed.
  .tuple(re(/^K#[A-Za-z0-9!#$%^*()_+.-]{6,38}$/), fc.boolean())
  .map(([value, encoded]) => {
    const shown = encoded ? encodeURIComponent(value) : value
    return sample(`my store said ${shown} twice: ${shown}`, [shown], [value])
  })

const secretSample = fc.oneof(
  bearerSample, bareBearerSample, jwtSample, anthropicSample, apiKeySample, oauthSample, privateKeySample, knownSample,
)

// Text around a secret. The separators keep the left edge clean, as a real secret's is (a key glued to a letter is part
// of a longer word, which the scrubber leaves alone on purpose).
const around = re(/^[a-zA-Z0-9 .,!?()\n]{0,30}$/)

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

const noLeak = (json: string, leak: string): boolean => !json.includes(JSON.stringify(leak).slice(1, -1))

test.prop(
  [
    fc.array(fc.tuple(around, secretSample, around), { minLength: 1, maxLength: 4 }),
    stepsArb,
    fc.array(fc.stringMatching(/^[a-z0-9]{0,7}$/), { maxLength: 3 }),
  ],
  { numRuns },
)('S1: no secret survives, however it is surrounded or nested', (parts, steps, shortKnown) => {
  const texts = parts.map(([before, s, after]) => `${before} ${s.text} ${after}`)
  const leaks = parts.flatMap(([, s]) => s.leaks)
  const known = [...parts.flatMap(([, s]) => s.known), ...shortKnown]

  for (const text of texts) {
    const out = scrubSecrets(text, known)
    for (const leak of leaks) {
      // A leak belongs to one text; check it only where it was put.
      if (text.includes(leak)) expect(out.includes(leak), `${leak} survived in ${out}`).toBe(false)
    }
  }
  const out = JSON.stringify(scrubDeep(nest(texts, steps), known))
  for (const leak of leaks) expect(noLeak(out, leak), `${leak} survived in ${out}`).toBe(true)
})

// Ordinary pieces a trace carries. None may hold an uppercase Q, X or Z, which the second test's known values use.
const ordinaryPiece = fc.oneof(
  fc.uuid(),
  re(/^[0-9a-f]{6,64}$/),
  re(/^r_[0-9a-z]{6,26}$/),
  re(/^t_[0-9a-z]{6,26}$/),
  re(/^[mc]_[0-9A-Za-z]{6,26}$/).map((s) => s.replace(/[QXZ]/g, 'k')),
  fc.tuple(fc.integer({ min: 0, max: 99999 }), fc.integer({ min: 0, max: 99 })).map(([a, b]) => `$${a}.${String(b).padStart(2, '0')}`),
  fc.tuple(fc.domain(), re(/^[a-z]{1,8}(-[a-z]{1,8}){0,2}$/), fc.integer({ min: 1, max: 99 })).map(([host, path, n]) => `https://${host}/${path}?page=${n}&q=${path}#top`),
  fc.constantFrom(
    'code=200', 'state=open', 'state=pending', '?code=404&state=ok', 'const code = 1', 'if (state === "open") {}',
    'task-force', 'risk-adjusted', 'ask-me-anything', 'desk-lamp-with-a-very-long-descriptive-name',
    'Basic plan', 'Basic information', 'Bearer of news', 'Bearer token', 'Authorization: required', 'authorization header',
    'a.b.c', 'file.name.ext', 'v1.2.3', 'www.example.co.uk', 'promo_code=SUMMER2026', 'zip-code=90210', 'barcode=1234567890123',
    'eyJ', 'sk-', 'ghp_', 'xoxb-', 'AKIA', 'AIza', 'pk-lf', 'shpat', 'client_secret', 'access_token', '2026-12-08', '#1042',
    '-----BEGIN CERTIFICATE-----', 'sk-ant', 'github_pat', 'sk_live', 'refresh token expired', 'id_token missing',
  ),
  re(/^[a-z]{1,12}$/),
)
const ordinaryText = fc
  .array(fc.tuple(ordinaryPiece, fc.constantFrom(' ', '\n', ', ', '. ', '; ')), { maxLength: 12 })
  .map((pairs) => pairs.map(([piece, sep]) => piece + sep).join(''))
// An alphabet with no `=`, `:`, `-`, `_` or uppercase letter: no prefix, name or header needs fewer.
const plainAlphabet = re(/^[a-z0-9 .,!?\n#$%/()]{0,200}$/)

test.prop(
  [fc.oneof(ordinaryText, plainAlphabet), re(/^[QXZ]{8,12}$/), fc.boolean()],
  { numRuns },
)('S2: text without a secret comes out unchanged', (text, knownValue, asDeep) => {
  const known = [knownValue, 'short']
  expect(scrubSecrets(text, known)).toBe(text)
  if (asDeep) expect(scrubDeep({ a: [text, { b: text }], n: 1 }, known)).toEqual({ a: [text, { b: text }], n: 1 })
})

const halfFormed = fc.constantFrom(
  'code=', 'state=', 'Bearer ', 'Authorization: ', 'authorization:"Basic ', 'sk-', 'sk-ant-', 'ghp_', 'eyJ', 'eyJabcd.eyJabcd.',
  '-----BEGIN PRIVATE KEY-----', '-----END PRIVATE KEY-----', '"access_token":"', '\\"id_token\\":\\"', 'access_token=',
  '[secret:oauth]', '[secret:jwt]', '[secret:bearer]', '[secret:known]', '[secret:', ']', '[', 'AKIA', 'xoxb-', 'shpat_', '&', '=', '"', '\\', ',',
)
const messy = fc
  .array(fc.oneof(halfFormed, secretSample.map((s) => s.text), re(/^[a-zA-Z0-9 =&:"'\\[\]._~%+/\n-]{0,20}$/)), { maxLength: 14 })
  .map((pieces) => pieces.join(''))

test.prop([messy, fc.array(re(/^[A-Za-z0-9]{8,14}$/), { maxLength: 2 })], { numRuns })('S3: scrubbing twice is scrubbing once', (text, known) => {
  const once = scrubSecrets(text, known)
  expect(scrubSecrets(once, known)).toBe(once)
  const deep = scrubDeep({ k: [text, { n: text }] }, known)
  expect(scrubDeep(deep, known)).toEqual(deep)
})
