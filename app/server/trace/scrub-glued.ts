// Test only: random texts that glue secret pieces, credential names, separators, encodings and known values together,
// for scrub.differential.test.ts. Pieces touch with no space between them, where the scrubber's reading is most fragile.

/** A seeded generator in [0, 1). */
export function seeded(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Vendor-shaped values are joined at run time so the repo's own secret scanning doesn't take a fake key for a real one.
const k = (...parts: string[]): string => parts.join('')
const AL = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const PEM_BODY = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'
const PEM = k('-----BEGIN PRIVATE KEY-----\n', PEM_BODY, '\n-----END PRIVATE KEY-----')

const KNOWN_POOL = ['K#!0_"!+', 'hunter2-hunter2/ab+c', 'K#$ -A \\\\', 'xxxxxxxx-token: ', 'Zq9wP3mN7vB2', 'sk-lf-1234abcd-5678', 'p@ss w0rd&x=1', 'abc/def+ghi==', 'h1234567ZZZZZZZZZ', 'Usi0Bm1\\f', 'G3pVxo%L7k']

// Half-formed and whole pieces: prefixes, names, separators, escapes, markers, URLs, PEM lines.
const PIECES = [
  'code=', 'state=', '?code=', '&state=', 'redirect_uri=', 'client_id=', '/callback?', 'Bearer ', 'Basic ', 'bearer ', 'Authorization: ', 'authorization:"Basic ', 'Authorization', '-Authorization',
  'sk-', 'sk-ant-', 'sk-xoxb-', 'ghp_', k('xo', 'xb-'), k('xa', 'pp-'), 'shpat_', 'AKIA', 'eyJ', 'eyJabcd.eyJabcd.', 'eyJd74U.BDFq.', '.sig', k('ya', '29.'), k('1/', '/0'), 'GOCSPX-', 'whsec_', k('sk', '_live_'),
  '-----BEGIN PRIVATE KEY-----', '-----BEGIN PRIVATE KEY-----\n', '-----BEGIN RSA PRIVATE KEY-----\\n', '-----END PRIVATE KEY-----', PEM,
  '"access_token":"', '\\"id_token\\":\\"', 'access_token=', 'password: ', 'password=', 'password', 'passwd:', 'x-api-key: ', 'x-api-key', '-token: ', '-token', 'token', 'token=', '_token=', 'secret', 'apikey:',
  'Cookie: ', 'Cookie: sid=', 'Cookie', 'https://', 'https://u:', 'pw@h/', 'postgres://admin:', 'postgres://u:pw1234@db', 'postgres', 'redis://:a@b', '@db.example.com/x', 'curl -u ', '--user=', '-u ', 'u:p ',
  '%3D', '%26', '%25', '%22', '%20', '%2F', '%3A', '%5C', '%0a', '%00', '%2', '\\n', '\\"', '\\\\"', '\\', '"', "'", '&', '=', ':', ': ', '+', ' ', '\n', ',', '?', '/', '#', '{', '}', '[', ']', '.', '_', '-',
  '[secret:oauth]', '[secret:known]', '[secret:bearer]', '[secret:', 'aA-.A~_a', 'abc123x', 'abcdefgh', '0123456789', 'AAAA0+/', 'Bearer%20vr1R3xNiK6fS6eyJ', 'password=hunter2', 'x-api-key: ab',
]

// Ordinary text around them.
const ORDINARY = [
  'The request failed with status 401. ', 'Retrying in 5s.\n', 'user said: "please check the invoice"\n', '{"id":42,"name":"Acme Co","email":"ops@acme.test"}',
  'GET https://api.example.com/v1/items?limit=10&cursor=abc HTTP/1.1\n', 'https://example.com/cb?code=4/0AXabc&state=xyz', 'set-cookie: sid=abcdef123456; Path=/', 'next=%2Fcb%3Fcode%3Dx%26state%3Dy',
  'naïve café 😀 ', 'ok ', 'done.', '; ', ', ',
]

/** What a known value may end in that reads as the start of a marker. */
const TAILS = ['[', '[s', '[secret:', '[secret:kn']

/** Two glued texts joined by a known value that ends in one of `TAILS`, or by that value cut before it, after a `%`. */
export function tailedCase(rnd: () => number): { text: string; known: string[] } {
  const before = gluedCase(rnd)
  const after = gluedCase(rnd)
  const value = before.known[0] ?? 'Plum-4821-lane'
  const tailed = value + TAILS[Math.floor(rnd() * TAILS.length)]!
  const shown = (): string => (rnd() < 0.5 ? value : tailed)
  return { text: `100% ${before.text.replaceAll(value, shown)}${shown()}${after.text}`, known: [tailed, ...before.known.slice(1), ...after.known] }
}

/** One glued text and the known values it is scrubbed with. */
export function gluedCase(rnd: () => number): { text: string; known: string[] } {
  const int = (n: number): number => Math.floor(rnd() * n)
  const pick = <T>(a: readonly T[]): T => a[int(a.length)]!
  const run = (alpha: string, min: number, max: number): string => Array.from({ length: min + int(max - min + 1) }, () => alpha[int(alpha.length)]).join('')
  // A random value may hold a literal `%XX`, and may decode shorter than the minimum length: its decoded text is a
  // secret too.
  const random = (): string => run(AL + '"\\%#+ -_/!.&=:', 8, 16)
  const known = Array.from({ length: int(3) }, () => (rnd() < 0.5 ? pick(KNOWN_POOL) : random()))
  const forms = (v: string): string[] => {
    const json = JSON.stringify(v).slice(1, -1)
    const url = encodeURIComponent(v)
    return [v, json, JSON.stringify(json).slice(1, -1), url, url.replaceAll('%20', '+'), url.toLowerCase(), v.replaceAll(' ', '+')]
  }
  const key = (): string =>
    pick([
      k('gh', 'p_', run(AL, 20, 36)),
      k('xo', 'xb-', run(AL + '-', 8, 20)),
      k('sk-', 'ant-', run(AL, 8, 20)),
      k('sk-', 'proj-', run(AL, 20, 24)),
      k('AK', 'IA', run('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 16, 16)),
      k('eyJ', run(AL, 4, 8), '.', run(AL, 4, 8), '.', run(AL + '_-', 0, 8)),
      k('Bearer ', run(AL, 16, 24), '1'),
      k('ya', '29.', run(AL, 16, 20)),
      k('1/', '/0', run(AL, 18, 22)),
      run(AL + '+/', 12, 30),
    ])
  const pieces: string[] = []
  for (let i = 0, n = 1 + int(12); i < n; i++) {
    const r = rnd()
    if (r < 0.4) pieces.push(pick(PIECES))
    else if (r < 0.5) pieces.push(pick(ORDINARY))
    else if (r < 0.6) pieces.push(run(AL, 1, 24))
    else if (r < 0.65) pieces.push(run(AL + '._~+/=-%"\\&:?#[]', 1, 12))
    else if (r < 0.85 && known.length > 0) {
      const f = pick(forms(pick(known)))
      pieces.push(rnd() < 0.3 ? f.slice(0, 1 + int(f.length)) : f)
    } else pieces.push(key())
  }
  const glued = pieces.join('')
  const wrap = pick<(t: string) => string>([
    (t) => t,
    (t) => t,
    (t) => JSON.stringify(`x\n${t}`),
    (t) => JSON.stringify(JSON.stringify({ log: t })),
    (t) => `/go?next=${encodeURIComponent(t)}`,
    (t) => `a=1&b=${encodeURIComponent(t).replaceAll('%20', '+')}`,
    (t) => `/go?next=${encodeURIComponent(`/in?x=${encodeURIComponent(t)}`)}`,
    (t) => encodeURIComponent(t),
  ])
  return { text: wrap(glued), known }
}

// Hostile units that nest one scrubber pattern inside another's value.
export const HOSTILE_NESTED_UNITS = [
  '-----BEGIN PRIVATE KEY-----\npassword: ',
  '-----BEGIN PRIVATE KEY-----\nComment: -----BEGIN PRIVATE KEY-----\n',
  '-----BEGIN PRIVATE KEY-----\n-----BEGIN PRIVATE KEY-----\n',
]
// Fragments that nest or meet in a hostile input, glued into every ordered pair.
export const HOSTILE_FRAGMENTS = [
  '\\',
  '-----BEGIN PRIVATE KEY-----',
  '-----BEGIN PRIVATE KEY-----\npassword: ',
  'password: ',
  'Authorization: ',
  'Bearer ',
  'sk-',
  'eyJ',
  'https://u:',
  '%3D',
  '"code":"',
  'a=b&',
]
/** `unit` repeated and cut to `size` characters. */
export const hostileText = (unit: string, size: number): string => unit.repeat(Math.ceil(size / unit.length)).slice(0, size)
export const FRAGMENT_RUNS: [label: string, make: (size: number) => string][] = HOSTILE_FRAGMENTS.flatMap((a) =>
  HOSTILE_FRAGMENTS.map((b): [string, (size: number) => string] => [JSON.stringify([a, b]), (size) => hostileText(`${a}${b}`, size)]),
)
