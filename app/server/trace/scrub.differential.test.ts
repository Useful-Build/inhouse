// The scrubber never replaces less than it did before it was made idempotent. scrub-baseline.ts is that scrubber, kept
// unchanged as the oracle: for glued texts (scrub-glued.ts) every character it replaced is replaced here too, and a second
// scrub changes nothing. The PR run draws from the fixed seeds 1 to 200,000; the deep tier's first share sweeps all of
// them, then a window of seeds that moves each night. The few ordinary shapes scrub-names.test.ts keeps are left out of
// the bar on purpose: glued texts don't form them.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, inject, it } from 'vitest'
import { DEEP_SHARE_ONE, runs } from '../../shared/testing/prop-runs.ts'
import { DEEP, fastestOf3Async } from '../../shared/testing/wall-clock.ts'
import { baselineSpans } from './scrub-baseline.ts'
import { gluedCase, seeded, tailedCase } from './scrub-glued.ts'
import { scrubSecrets, secretSpans } from './scrub.ts'

/** Why `text` fails the bar, or null: a character the baseline replaced and this scrubber keeps, or a second scrub that changes it. */
function failure(text: string, known: readonly string[]): string | null {
  const replaced = new Uint8Array(text.length)
  for (const s of secretSpans(text, known)) replaced.fill(1, s.start, s.end)
  for (const b of baselineSpans(text, known)) {
    const kept = replaced.subarray(b.start, b.end).indexOf(0)
    if (kept !== -1) return `keeps ${JSON.stringify(text.slice(b.start + kept, b.end))}, which the baseline replaced`
  }
  const once = scrubSecrets(text, known)
  const twice = scrubSecrets(once, known)
  return twice === once ? null : `a second scrub turns ${JSON.stringify(once)} into ${JSON.stringify(twice)}`
}

/**
 * Whether `text` fails the bar only in the known follow-up class (`KNOWN_FOLLOW_UPS` below pins one): a second scrub
 * that reads an OAuth value across a known value's marker.
 */
function isKnownFollowUp(text: string, known: readonly string[]): boolean {
  const replaced = new Uint8Array(text.length)
  for (const s of secretSpans(text, known)) replaced.fill(1, s.start, s.end)
  if (baselineSpans(text, known).some((b) => replaced.subarray(b.start, b.end).includes(0))) return false
  const once = scrubSecrets(text, known)
  const twice = scrubSecrets(once, known)
  if (twice === once) return false
  // The second scrub reads an OAuth value across a known value's marker, so the one change it makes puts
  // `[secret:oauth]` over a stretch of the first output that holds `[secret:known]`.
  let p = 0
  while (once[p] === twice[p]) p++
  const OAUTH = '[secret:oauth]'
  const rest = twice.slice(p + OAUTH.length)
  return twice.startsWith(OAUTH, p) && once.endsWith(rest) && once.slice(p, once.length - rest.length).includes('[secret:known]')
}

const caseOf = (seed: number): string => {
  const { text, known } = gluedCase(seeded(seed))
  const why = failure(text, known)
  return why === null ? '' : `seed ${seed}: ${JSON.stringify(text)} with ${JSON.stringify(known)} ${why}`
}

// Each glued text is a few dozen characters, so a run checks ten. Seeds come from the range the deep sweep below proves
// clean: past it, a rare text still trips a class (the nightly window below reports each), and a pull request's
// checks must not fail on a draw.
test.prop([fc.integer({ min: 1, max: 200_000 - 9 })], { numRuns: runs('default') })('replaces all the baseline replaced in glued texts, and scrubbing twice changes nothing', (seed) => {
  const failed = Array.from({ length: 10 }, (_, i) => caseOf(seed + i)).filter(Boolean)
  expect(failed).toEqual([])
})

// Seeds from a range swept clean once, as above.
test.prop([fc.integer({ min: 1, max: 80_000 - 9 })], { numRuns: runs('default') })('replaces all the baseline replaced around a known value that ends as a marker starts, and scrubbing twice changes nothing', (seed) => {
  for (let i = 0; i < 10; i++) {
    const { text, known } = tailedCase(seeded(seed + i))
    expect(failure(text, known), `seed ${seed + i}: ${JSON.stringify(text)} with ${JSON.stringify(known)}`).toBeNull()
  }
})

describe.runIf(DEEP_SHARE_ONE)('glued texts at seeds 1 to 200,000 against the baseline', () => {
  it('replaces all the baseline replaced in each, and scrubbing twice changes nothing', { timeout: 900_000 }, () => {
    const failed: string[] = []
    for (let seed = 1; seed <= 200_000 && failed.length < 10; seed++) {
      const why = caseOf(seed)
      if (why !== '') failed.push(why)
    }
    expect(failed).toEqual([])
  })
})

// Tonight's window starts at the run's seed (deep.yml draws one for each share every night, and PROP_SEED replays it),
// so each night checks texts no earlier night did. A text of a known follow-up class (`KNOWN_FOLLOW_UPS` below) is
// counted, not failed; any other is a new class, and fails the night with its seed.
const RUN_SEED = Number((inject as (key: string) => unknown)('propSeed'))
const WINDOW = 100_000

describe.runIf(DEEP_SHARE_ONE)('glued texts in a seed window that moves each night against the baseline', () => {
  it('finds no new class of text the scrubber replaces less of, or changes on a second scrub', { timeout: 900_000 }, () => {
    const fresh: string[] = []
    let followUps = 0
    for (let seed = RUN_SEED; seed < RUN_SEED + WINDOW && fresh.length < 10; seed++) {
      const { text, known } = gluedCase(seeded(seed))
      if (failure(text, known) === null) continue
      if (isKnownFollowUp(text, known)) followUps++
      else fresh.push(caseOf(seed))
    }
    console.log(`Glued texts at seeds ${RUN_SEED} to ${RUN_SEED + WINDOW - 1}: ${fresh.length} of a new class, ${followUps} of a known follow-up class.`)
    expect(fresh).toEqual([])
  })
})

// Vendor-shaped values are joined at run time so the repo's own secret scanning doesn't take a fake key for a real one.
const k = (...parts: string[]): string => parts.join('')
const BEGIN = k('-----BEGIN', ' PRIVATE KEY-----')
const ANT = k('sk-', 'ant-')
const PROJ = k('sk-', 'proj-')
const LF = k('sk-', 'lf-')
const GHP = k('gh', 'p_')
const XOXB = k('xo', 'xb-')
const XAPP = k('xa', 'pp-')
const AKIA = k('AK', 'IA')
const SHPAT = k('shp', 'at_')
const YA29 = k('ya', '29.')
const RT = k('1/', '/0')
const EYJ = k('ey', 'J')

const scrub = (text: string): string => scrubSecrets(text, [])
const AKIA_KEY = k(AKIA, 'IOSFODNN7EXAMPLE')
const JWT = k(EYJ, 'hbGciOiJSUzI1NiJ9.', EYJ, 'zdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLWJ5dGVz')

it('finds every one of a run of glued secrets, so scrubbing twice changes nothing', () => {
  const aiza = (c: string) => k('AI', 'za', c.repeat(35))
  const glued = ['A', 'B', 'C', 'D', 'E', 'F'].map(aiza).join('')
  const once = scrub(glued)
  expect(once).toBe('[secret:api_key]'.repeat(6))
  expect(scrub(once)).toBe(once)
  expect(scrub(`${AKIA_KEY}${JWT}`)).toBe('[secret:api_key][secret:jwt]')
  // What a match passes over before its hit is read by the first scrub: a key glued into a credential name (its value
  // quoted, bare or already a marker), and a `Basic` value a form body's `+` joined to a URL credential's scheme.
  const passedOver: [text: string, once: string][] = [
    ['shpat_xoxb-authorization:"Basic ', 'shpat_[secret:api_key]:"[secret:bearer]'],
    ['sk-xoxb-Authorization: Bearer aA-.A~_a', 'sk-[secret:api_key]: [secret:bearer]'],
    ['sk-xoxb-Authorization: [secret:bearer]', 'sk-[secret:api_key]: [secret:bearer]'],
    [`x-${k('gh', 'p_', 'A'.repeat(24))}-token: abc123x`, 'x-[secret:api_key]-token: [secret:credential]'],
    ['a=1&b=%5Cauthorization%3A%22Basic+connect+redis%3A%2F%2F%3Aa-%2B~a-~*%40db.example.com%2Fx+now', 'a=1&b=%5Cauthorization%3A%22[secret:bearer]%3A%2F%2F%3A[secret:credential]%40db.example.com%2Fx+now'],
    // The name a JWT ran into is read as after a clean edge: its quoted value goes whole.
    ['a=1&b=eyJ--00.A0_0.authorization%3A%22Basic+connect+redis%3A%2F%2F%3A%2B!0*%24*-.%40db.example.com%2Fx+now', 'a=1&b=[secret:jwt]%3A%22[secret:bearer]'],
    ['a=1&b=_authorization%3A%22Basic+connect+https%3A%2F%2Fu%3AA0..*0_-%40db.example.com%2Fx+now', 'a=1&b=_authorization%3A%22[secret:bearer]%3A%2F%2Fu%3A[secret:credential]%40db.example.com%2Fx+now'],
  ]
  for (const [text, expected] of passedOver) {
    const once2 = scrub(text)
    expect(once2, text).toBe(expected)
    expect(scrub(once2), text).toBe(once2)
  }
})

// Counterexamples, each failing before this change: shrunk from the glued sweeps, and the review's own (a 360k-input
// differential and its idempotence failures). The classes: a hit that ran past a key, name, scheme or key block glued on
// (`overrun` in scrub.ts); a separator or quote a name took from a known value's start, and a known value's word tail
// (`knownWords`); a cookie or flag value holding a key block; a key glued after a JSON escape (`\nxoxb-postgres://`);
// an OAuth sign or `code` read only once a marker split its name off (`...AKIA...redirect_uri=`); a secret or marker
// after an Authorization value's first word (`ok Bearer <token>`); a flag's value cut where a URL inside it was read
// (`-u s://:a@`).
const PINNED: [text: string, known: string[], once: string][] = [
  [`G3pVxo%25L7kG3pVxo%25L7k${YA29}SpHbZG-G3pVredis%3A%2F%2F%3Aa%40`, ['G3pVxo%L7k'], '[secret:known]%3A%2F%2F%3A[secret:credential]%40'],
  [`${EYJ}d74U.BDFq.bearer o2defabc/def+ghi==i=`, ['abc/def+ghi=='], '[secret:jwt]='],
  [`-u xxxxxxxx-token%3a%20${RT}rfwlWZU0pkVysf7u`, ['xxxxxxxx-token: ', 'MBEwTe:Ftxm=PW'], '-u [secret:credential]'],
  ['a=%3Fcode%3D4%FAXabc%26state%3DyUsi0Bm1%5Cff%3A', ['Usi0Bm1\\f'], 'a=%3Fcode%3D[secret:oauth]%26state%3D[secret:oauth]%3A'],
  ['apikey:bBearer -pvmT1j9R2Iredis://:a@', [], 'apikey:[secret:credential]://:[secret:credential]@'],
  ['%3D6viQI%26YSCtPrpasswd%3D6viQI%26YSCtPr-', ['K#$ -A \\\\', '=6viQI&YSCtPr'], '[secret:known][secret:known]'],
  ['%3Dcj%5Cns!1tQJAuthorization%3Dcj%5Cns!1tQJ"', ['=cj\\ns!1tQJ'], '[secret:known][secret:known]"'],
  ['xxxxxxxx-token%3A+AZ%3A4Bgq2OAZ%3A4Bgq2OF', ['xxxxxxxx-token: ', 'AZ:4Bgq2O'], '[secret:known]'],
  [`${EYJ}d74U.BDFq._token%3D%2B1sRrZYUvVU`, [' 1sRrZYUvV', 'f4Nmw4As0A'], '[secret:jwt]%3D[secret:known]'],
  ['authorization%3Aasic+C%5C%23J%22T%2629%26%2BkPC%5C%23J%22T%2629%26%2BkPP', ['C\\#J"T&29&+kP'], 'authorization%3A[secret:bearer]'],
  [`pass%3AUsi0Bm1%5Cf${EYJ}w2D4.done.`, ['Usi0Bm1\\f', 'u4=%R+G6zKCW'], 'pass%3A[secret:credential]'],
  [`K%2523%2524%252B-A%252B%255C%255C${YA29}0yAMOWn7OOv59v3K%252523%252524%252B-A%252B%25255C%25255Cru%25253a`, ['K#$ -A \\\\', 'Rd-U:som'], '[secret:known]%25253a'],
  ['Cookie%3dONgZ%5C%22NIOONgZ%22NIOw', ['ONgZ"NIO'], 'Cookie%3d[secret:cookie]'],
  [`sk-ant${BEGIN}t-cookie: sid=23456; 22${PROJ}3w7OkjA2DhQB7VP8TSEon7${AKIA}ZHR8QDS3Q3T7AUVJ-----END `, [], '[secret:anthropic]'],
  ['apikey%3A522!%K%23!0_%5C%5C%5C%22!%2B1%2F%2F0BQSvmfGyQ2204020', ['K#!0_"!+'], 'apikey%3A[secret:credential]'],
  ['abc%2fdef%2bghi%3d%3dabc%2Fdef%2Bghi%3D%3D1%2F%2F0TCjEn7ODpAgZ263D', ['G3pVxo%L7k', 'abc/def+ghi=='], '[secret:known]'],
  ['%228o%2FbLH2CoyL7Token%3A%228o%2FbLH2CoyL7TQ', ['h1234567ZZZZZZZZZ', '"8o/bLH2CoyL7T'], '[secret:known]%3A[secret:known]'],
  [`Bearer+XzMkW3B1password%3AYk-ant-TFefA4GtMZ1KiOCNoTeM${ANT}usNRIB7z3dSkYet${AKIA}set-cookie%3A+sid%3Dabcdef123456%3F`, [], '[secret:bearer]%3A[secret:credential]'],
  ['pass%3Aapi-key%3A%20axxxxxxxx-token%3A%20u%3A', ['xxxxxxxx-token: '], 'pass%3A[secret:credential]%3A%20[secret:credential]%3A'],
  [`K%23!0_%22!%2BVU4UDROC%5Cb${YA29}1oPjQJHVe5ZBJEIv`, ['K#!0_"!+', 'VU4UDROC\\b'], '[secret:known]'],
  [`code=4/0AXabc&state=Usi0Bm1\\f${RT}zlFKCIb57s9I9sFQ`, ['Usi0Bm1\\f', 'p@ss w0rd&x=1'], 'code=[secret:oauth]&state=[secret:oauth]'],
  [`Bearer%20BbSdURl5MUsi0Bm1%5Cf${EYJ}d74U.BDFq.token%3AUsi5Cn`, ['Usi0Bm1\\f'], '[secret:bearer]%3A[secret:credential]'],
  [`token=cookie: =${BEGIN}a29.ETaILNfuBoNA9bU4PRXeg3pvxo%2-token'`, ['AXBOTdTJXu!8%b', 'G3pVxo%L7k'], 'token=[secret:credential]: [secret:cookie]'],
  [`sk-ant${BEGIN}cookie:d=Path22${PROJ}3w7OkjA2DhQB7VP8TSEon7${AKIA}ZHR8QDS3Q3T7AUVJ-----END `, [], '[secret:anthropic]'],
  [`${YA29}vVf9lbFzu1Cookie%3A%3D-----BEGIN%20PRIVATE%20KEY-----UkIoU28WbQ7NvqEsnA${XOXB}Retrying0in05s.%0A`, [], '[secret:oauth]%3A[secret:cookie]'],
  [`${EYJ}Dm0N.6pYP.${RT}M4W${XAPP}${GHP}${YA29}IOMTcKset-cookie=/`, [], '[secret:jwt]=[secret:cookie]'],
  [`sk-RFnOi${EYJ}v3EvhFFrdone.${EYJ}GcEL.Ht7KtW1J.iPI${AKIA}12KTK26HGM7BI09Cpassword%3A9O5Y0L`, [], '[secret:api_key]%3A[secret:credential]'],
  [`-u%20Authorization%253A%20--user%3Dg22F0xGBSveLIeUBjj1JzOnPkptmT.O%3A${GHP}sMyl8zVESbTqh253Aoauth%5D`, [], '-u%20[secret:credential]%20[secret:bearer]'],
  [`xxxxxxxx-token%3A+%Authorization%3A+Bearer+proj-7ChKdTUDnz450IxbhQ5pkQ${AKIA}G4XYA3F3805t%3B`, ['xxxxxxxx-token: '], '[secret:known][secret:credential]'],
  ['state=--user=ij7tzAwO6CHMzrYr8code=TNkYPbQ3JSk9Q/b3RQDFoBsjra2x-api-key:', [], 'state=[secret:oauth]'],
  [`\\n${XOXB}ZcVredis://:a@`, [], '\\n[secret:api_key]://:[secret:credential]@'],
  [`\\n${XOXB}postgres://:4@`, ['mIC"TdN 9=44E'], '\\n[secret:api_key]://:[secret:credential]@'],
  [`=${AKIA}VTRGUJPLGHQ6DAIPredirecturi%3D%2526state%253Dn`, ['\\OiJRxiWpH3"EU', 'p@ss w0rd&x=1'], '=[secret:api_key]redirecturi%3D%2526state%253D[secret:oauth]'],
  ['request p@ss w0rd&x=1 (p@ss w0rd&x=1)https://example.com/cb?code=4/0AXabc&state=xyzThe key is p@ss w0rd&x=1. , The key is p@ss w0rd&x=1. , p@ss w0rd&', ['p@ss w0rd&x=1'], 'request [secret:known] ([secret:known])https://example.com/cb?code=[secret:oauth]&state=[secret:oauth] key is [secret:known]. , The key is [secret:known]. , [secret:known]'],
  [`sk-${XOXB}abcpostgres://u:pw1234@dbBearer ${RT}aaaaaaaaaaaaaaaaaa`, ['K#$ -A \\\\'], 'sk-[secret:api_key]://u:[secret:credential]@dbBearer [secret:oauth]'],
  [`${BEGIN}\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----client_id=state=-=K#$ -A \\\\\\`, ['K#$ -A \\\\'], '[secret:private_key]client_id=state=[secret:oauth]'],
  [`%3A%20G3pVxo%25L7kG3pVxo%25L7k${ANT}aaaaaaaa${SHPAT}aaaaaaaaaaaaaaaa-----BEGIN%20PRIVATE%20KEY-----%0AMIIEvQIBADANBgkqhkiG9w0BAQEFAASC%0A-----END%20PRIVATE%20KEY-----${SHPAT}G3pVxo%25L`, ['G3pVxo%L7k'], `%3A%20[secret:known]${SHPAT}[secret:known]`],
  [`${GHP}aaaaaaaaaaaaaaaaaxxxxxxxx-token%3A%20aA-.A~_aauthorization${BEGIN}client_id=client_id="sk-xxxxxxxx-token%3A%2`, ['xxxxxxxx-token: '], '[secret:api_key]'],
  [`${SHPAT}aaaaaaaaaaaaaaaaxxxxxxxx-token:  -abc123x{`, ['xxxxxxxx-token: '], '[secret:api_key] [secret:credential]{'],
  [`,${GHP}AAAAAAAAAAAAAAAAAAAAAAAAxxxxxxxx-token: sk-${XOXB}${AKIA}ABCDEFGHIJKLMNOPxxxxxxxx-token: `, ['xxxxxxxx-token: '], ',[secret:api_key]'],
  [`code=[secret:bearer]\\"u:p %25${SHPAT}aaaaaaaaaaaaaaaahunter2-hunter2%2Fab%2BcBearer%20vr1R3xNiK6fS6${EYJ}${BEGIN}\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----hunter2-hunter2/a`, ['hunter2-hunter2/ab+c'], 'code=[secret:bearer]\\"u:p %25[secret:api_key][secret:known]'],
  [`${GHP}AAAAAAAAAAAAAAAAAAAAAAAA${LF}1234abcd-5678${EYJ}d74U.BDFq.bearer abcdefghij0123456789${GHP}${LF}1234abcd`, [`${LF}1234abcd-5678`, 'xxxxxxxx-token: '], '[secret:api_key]'],
  [`${SHPAT}aaaaaaaaaaaaaaaahttps%3A%2F%2Fu%3A${SHPAT}aaaaaaaaaaaaaaaaxxxxxxxx-token%253A%2520Cookiexxxxxxxx-token%3A%20xxxxxxxx-token%3A`, ['xxxxxxxx-token: ', 'K#$ -A \\\\'], '[secret:api_key]%3A%2F%2Fu%3A[secret:api_key]'],
  [`G3pVxo%25L7k${EYJ}hbGciOiJG3pVxo%25L7k0123456789postgres%3A%2F%2Fu%3Apw1234%40db.sig%253A-Authorization`, ['G3pVxo%L7k'], '[secret:known]%3A%2F%2Fu%3A[secret:credential]%40db.sig%253A-Authorization'],
  [`%0A${PROJ}aaaaaaaaaaaaaaaaaaaaG3pVxo%25L7k${EYJ}d74U.BDFq.Bearer%2520vr1R3xNiK6fS6${EYJ}1%2F%2F0aaaaaaaaaaaaaaaaaa`, ['G3pVxo%L7k'], '%0A[secret:api_key]'],
  [`}${GHP}aaaaaaaaaaaaaaaaaxxxxxxxx-token%3A%20AAAA0+/code=Basic dXNlcjpwYXNzd29yZA==xxxxxxxx-token%`, ['xxxxxxxx-token: '], '}[secret:api_key][secret:known]'],
  [`password=hunter2postgres://u:pw1234@dbBearer ${SHPAT}aaaaaaaaaaaaaaaaxxxxxxxx-token: secretCookiepw@h/${BEGIN}xxxxxxxx-to`, ['xxxxxxxx-token: '], 'password=[secret:credential] [secret:api_key]'],
  [`${GHP}AAAAAAAAAAAAAAAAAAAAAAAAtokenxxxxxxxx-token%3A%20token=Basic dXNlcjpwYXNzd29yZA==xxxxxxxx-token: Basic dXNlcjpwYXNzd29yZA==%3Axxxxxxxx-toke`, ['xxxxxxxx-token: ', 'K#!0_"!+'], '[secret:api_key][secret:known] dXNlcjpwYXNzd29yZA==%3A[secret:known]'],
  [`Basic ${RT}aaaaaaaaaaaaaaaaaap@ss w0rd&x=1sk-${XOXB}postgres://u:pw1234@db`, ['p@ss w0rd&x=1', 'Zq9wP3mN7vB2'], '[secret:bearer]://u:[secret:credential]@db'],
  [`Bearer +${SHPAT}aaaaaaaaaaaaaaaaxxxxxxxx-token: https://abc123x[secret:bearer]_?xxxxxxxx-to`, ['xxxxxxxx-token: '], 'Bearer +[secret:api_key][secret:bearer]_?[secret:known]'],
  [`%2525${GHP}AAAAAAAAAAAAAAAAAAAAAAAAxxxxxxxx-token%3A%20%253Dxxxxxxxx-toke`, ['xxxxxxxx-token: '], '%2525[secret:api_key][secret:credential]'],
  [`%23postgres%3A%2F%2Fu%3Apw1234%40dbclient_id%3D${GHP}aaaaaaaaaaaaaaaaaxxxxxxxx-token%253A%2520sk-${XOXB}-${EYJ}d74U.BDFq.AAAA0%2B%2F%5Bsecret%3Abearer%5Dxxxxxxxx-to`, ['xxxxxxxx-token: '], '%23postgres%3A%2F%2Fu%3A[secret:credential]%40dbclient_id%3D[secret:api_key]%5Bsecret%3Abearer%5D[secret:known]'],
  [`password%3Dhunter2%5C%22${XOXB}aaaaaaaa-G3pVxo%25L7k${EYJ}d74U.BDFq.bearer%20abcdefghij0123456789Basic%20G3pVxo%25L`, ['G3pVxo%L7k'], 'password%3D[secret:credential]%5C%22[secret:api_key]%20[secret:known]'],
  [`${PROJ}aaaaaaaaaaaaaaaaaaaa%23${YA29}aaaaaaaaaaaaaaaaxxxxxxxx-token%3A%20${SHPAT}aaaaaaaaaaaaaaaaxxxxxxxx-token%3A%20%3Fclient_id%3DaA-.A~_axxxxxxxx-toke`, ['xxxxxxxx-token: '], '[secret:api_key]%23[secret:oauth][secret:credential]'],
  [`${XOXB}U${EYJ}abcd.${EYJ}abcd.done.`, ['n.7ZZZ 6GOrR'], '[secret:api_key]'],
  [`"x\\n${EYJ}mKnzQ.sWaeqCK.ZoiWm=Authorization: ok Bearer K33oQ1iM95q7UNwRL9x1"`, [], '"x\\n[secret:jwt]=Authorization: [secret:bearer]"'],
  ['Authorization:k [secret:rer]', [], 'Authorization:[secret:bearer]'],
  ['Authorization: ok abcdefgh x', ['abcdefgh'], 'Authorization: [secret:bearer]'],
  [`${AKIA}QEGQG2G389DNC1I8-u+s%3A%2F%2F%3Aa%40`, [], '[secret:api_key]-u+[secret:credential]'],
  ['Usi0Bm1%5C%5C%5C%5Cfl+-u+s%3A%2F%2F%3Aa%40', ['Usi0Bm1\\f', 'Z9ekF/fU:QSzt'], '[secret:known]+-u+[secret:credential]'],
  [`${AKIA}ZPJQT0H133NW779O${AKIA}HNSN01AGFVEUWXWM${AKIA}NFFGHZZT2X5LEINCookie:=`, [], '[secret:api_key][secret:api_key][secret:api_key]ookie:[secret:cookie]'],
  [`Usi0Bm1%5Cf${EYJ}abcd.${EYJ}abcd.done.`, ['/15bvMlsY', 'Usi0Bm1\\f'], '[secret:known]'],
  ['Authorization%3AA%2B%5CXzIqtAa', ['n4m%A3ExH5=lL', '\\XzIqtAa+O+VM'], 'Authorization%3A[secret:bearer]'],
  // A token glued in front of a known value found before decoding; a known value holding `%XX` cut short; one past
  // ASCII, percent-encoded; a JWT start glued to a percent-encoded Authorization header.
  ['Bearer PREFIXhunter2hunter2 %20', ['hunter2hunter2'], '[secret:bearer] %20'],
  // The same, with the token's line under the name's: only the whole text shows the two lines as one credential.
  ['Authorization: Bearer\nPREFIXhunter2hunter2 %20', ['hunter2hunter2'], 'Authorization: [secret:bearer] %20'],
  ['said%20K#Ab%41%42%4', ['K#Ab%41%42%43%44'], 'said%20[secret:known]'],
  ['/go?next=said%20K%23abcd%254', ['K#abcd%41xyz12'], '/go?next=said%20[secret:known]'],
  ['x=p%C3%A4ssw%C3%B6rd-secret&y=1', ['pässwörd-secret'], 'x=[secret:known]&y=1'],
  // One past ASCII, percent-encoded, glued to the next one, plain or encoded: the first one's word tail doesn't hide it.
  ['p%c3%a4ssw%c3%b6rd-secretpässwörd-secret x', ['pässwörd-secret'], '[secret:known] x'],
  ['p%C3%A4ssw%C3%B6rd-secretpässwörd-secret%x', ['pässwörd-secret'], '[secret:known]%x'],
  ['a p%c3%a4ssw%c3%b6rd-secretpässwörd-secret x', ['pässwörd-secret'], 'a [secret:known] x'],
  ['p%C3%A4ssw%C3%B6rd-secretp%C3%A4ssw%C3%B6rd-secret x', ['pässwörd-secret'], '[secret:known] x'],
  // One past ASCII, percent-encoded, read with the text around it as the baseline read it: inside a credential, after a
  // name and its separator, before a Bearer token.
  ['password%3Dp%C3%A4ssw%C3%B6rd-secret%25C3%25A4ssw x', ['pässwörd-secret'], 'password%3D[secret:credential] x'],
  ['a=xxxxxxxx-token%253a%2520Gr%C3%BC%C3%9Fe-t%C3%B6k%E2%82%ACn9The+request+failed', ['xxxxxxxx-token: ', 'Grüße-tök€n9'], 'a=[secret:known]'],
  ['XvA0Y%C3%A4%C3%9FONS%25Bearer YPDGbEOl4vdYfhWy1bJvJ7tmYUow4Cag3o4f', ['XvA0YäßONS%'], '[secret:known]'],
  // A key block starting in the word tail of a value found inside another's.
  ['"{\\"log\\":\\"K#!0_\\\\\\"!+bpNsS_OooS:F:-----BEGIN PRIVATE KEY-----7ujKaVOL0B2LgnqrPOAKIAARYDDJ8P42FR7ZA7 K%23!0_%22!%2B\\"}"', ['K#!0_"!+', 'bpNsS_OooS:F:'], '"{\\"log\\":\\"[secret:known]'],
  ['p@ss-word1p@ss-word1 %20', ['p@ss-word1'], '[secret:known] %20'],
  // A key block glued after one past ASCII, percent-encoded, or after a value found inside another's word tail.
  [`xjl%F0%9F%98%80%D0%BA%C3%B6xN${BEGIN}\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY----- ok`, ['xjl😀кöxN'], '[secret:known] ok'],
  [`tokenG3pVxo%L7kXp7A1VFx3qvlz#5${BEGIN}\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY----- ok`, ['G3pVxo%L7k', '7A1VFx3qvlz#5'], 'token[secret:known][secret:known] ok'],
  ['a=1&b=eyJabcd.eyJabcd.authorization%3A%22Basic+connect+https%3A%2F%2Fu%3A!*0*a~~.%40db.example.com%2Fx+now', [], 'a=1&b=[secret:jwt]%3A%22[secret:bearer]'],
  // A `-u` or cookie line that starts more than 128 characters before the end of a `state` value it runs past.
  [
    `a=1&b=https%3A%2F%2Fexample.com%2Fcb%3Fcode%3D4%2F0AXabc%26state%3Dxyz-----END+PRIVATE+KEY-----curl+-u+The+request+failed+with+status+401.+${XOXB}7owrSpdYoseUZ7iRggLed9rKlXYbCXSlEk3y%3Apassword%3Dhunter2rPHuN47TKFFuBfqBVFaRetrying+in+5s.%0A`,
    [],
    'a=1&b=https%3A%2F%2Fexample.com%2Fcb%3Fcode%3D[secret:oauth]%26state%3D[secret:oauth]%0A',
  ],
  [
    `a=1&b=https%3A%2F%2Fexample.com%2Fcb%3Fcode%3D4%2F0AXabc%26state%3Dxyz${AKIA}GkWaWdz.F%25i0AAAA0%2B%2Fna%C3%AFve+caf%C3%A9+%F0%9F%98%80+Cookie%253ABearer+7ob7zyKWGsSqWN1oZPscQk71Bearer+XxJflTbTTbMt9vEPyUiG1${YA29}V1w8VVm9B7pb4C6Prh0GET+https%3A%2F%2Fapi.example.com%2Fv1%2Fitems%3Flimit%3D10%26cursor%3Dabc+HTTP%2F1.1%0A%253D`,
    [],
    'a=1&b=https%3A%2F%2Fexample.com%2Fcb%3Fcode%3D[secret:oauth]%26state%3D[secret:oauth]%0A%253D',
  ],
  // A hit that ran over the start of a key, a JWT or a `-u` value, and over a name or URL credential that starts sooner
  // but whose own hit starts later: the one whose hit starts first is read next, or its tail is left behind.
  [`${GHP}jSTC4KGBm7kemmVn0M0dx${ANT}${AKIA}12WT4Y70XWQ2BCHM${EYJ}XD0X.RnU471vM.Swf-.iqjwHVy3e2mkYPdax-api-key: ab%2set-cookie: sid=abcdef123456; Path=/${AKIA}SQ960P1NOYFMW6Q3`, [], '[secret:api_key].iqjwHVy3e2mkYPdax-api-key: [secret:credential]: [secret:cookie]'],
  [`/go?next=%2Fin%3Fx%3DBearer%2520n5jroRlbI4rxkFaVh2wRBVM1h9JmySgZHXjetxbjT5xDEkJpDsu0${GHP}Basic%2520%252B${AKIA}OXN0GHO10WGKZSI8${PROJ}wlog8U4004Wgi0UDmuoJeset-cookie%253A%2520sid%253Dabcdef123456%253B%2520Path%253D%252F`, [], '/go?next=%2Fin%3Fx%3D[secret:bearer]%253A%2520[secret:cookie]'],
  [`a=1&b=${YA29}Tcbb2S7PlMvDIqaMmRQ.sig${GHP}QP6jPQQRT48kjZI62Zylu2gzjKBearer+slVcIy6xZoYNZiP0hT8uV1${YA29}sxMhNipHkWZ25tVKZUPDsCzoDrs71zD3kBearer+VvWVYHDIc9YZ37oEanwYIG1curl+-u+postgres%3A%2F%2Fu%3Apw1234%40db${ANT}RR4Gx3noBlf3`, [], 'a=1&b=[secret:oauth]'],
  // A known value starting inside the word after an `Authorization` value's first, or right after that word.
  [
    `/go?next=%2Fin%3Fx%3Dxxxxxxxx-tokenxAuthorization%253A%2520ok%2520Cookiex%255C1wyLHrnext%253D%25252Fcb%25253Fcode%25253Dx%252526state%25253Dy${GHP}3VgJfLjUCypwg4NMDtaqhxniXZMlMkCjqSFx%25255C1wyLHr`,
    ['x\\1wyLHr', 'xxxxxxxx-token: '],
    '/go?next=%2Fin%3Fx%3Dxxxxxxxx-tokenxAuthorization%253A%2520[secret:bearer]',
  ],
  [
    `a=1&b=Authorization%3A+YAA%2BB%5C%5CXzIqtAa%2BO%2BVM${BEGIN.replaceAll(' ', '+')}%0AMIIEvQIBADANBgkqhkiG9w0BAQEFAASC%0A-----END+PRIVATE+KEY-----${XOXB}%22`,
    ['n4m%A3ExH5=lL', '\\XzIqtAa+O+VM'],
    `a=1&b=Authorization%3A+[secret:bearer]${XOXB}%22`,
  ],
  // The same with a `mysql` password, whose match starts at the first word.
  ['Authorization: mysql -p{\\"Authorization\\":\\"***"}', [], 'Authorization: [secret:bearer]\\"Authorization\\":\\"[secret:bearer]'],
  // A secret on an earlier line than the known value it runs into: past a key block with no END line, one whose BEGIN an
  // earlier hit took, and quoted parameters left open on two lines.
  [`%20p%40ss12word${BEGIN}\nMII hunter2-hunter2/ab+c\nAuthorization: Bearer\nhunter2-hunter2/ab+c x`, ['p%40ss12word', 'hunter2-hunter2/ab+c'], '%20[secret:known]\nAuthorization: [secret:bearer] x'],
  [`%20${LF}1234a${LF}1234abcd-5678${BEGIN} x\nmid line\nzz ${LF}1234abcd-5678 t`, [`${LF}1234abcd-5678`], '%20[secret:api_key] t'],
  // One left open by an escaped quote reads on over the blank line; one after characters encoded deeper than its field.
  ['%20hunter2-hunter2Authorization: Digest response=\\"6629fae49393a05397450978507c4ef1\n\nhunter2-hunter2 x', ['hunter2-hunter2'], '%20[secret:known]: [secret:bearer] x'],
  ['%20hunter2-hunter2Authorization: Digest response=%41"6629fae49393a05397450978507c4ef1\nhunter2-hunter2 x', ['hunter2-hunter2'], '%20[secret:known]: [secret:bearer] x'],
  ['%20hunter2-hunter2Authorization%3A Digest response%3D%2541%226629fae49393a05397450978507c4ef1\nhunter2-hunter2 x', ['hunter2-hunter2'], '%20[secret:known]%3A [secret:bearer] x'],
  // A header inside a key block with no END line that starts well before the block's end and runs on past it.
  [`x="${BEGIN}\nMII\nMII\nAuthorization: Digest a=${'k'.repeat(300)}, r="abc123" ok`, [], 'x="[secret:private_key]'],
  // The first block runs on into the line of the next one's BEGIN, up to the value there.
  [`%20Zq9wP3mN7vB2${BEGIN}\nMII Cookie: a=b; c=Zq9wP3mN7vB2${BEGIN}\n-----END PRIVATE KEY-----\nplain`, ['Zq9wP3mN7vB2'], '%20[secret:known]\n-----END PRIVATE KEY-----\nplain'],
  ['%20Zq9wP3mN7vB2Authorization: Digest nonce="ab\nAuthorization: Digest nonce="ab\nZq9wP3mN7vB2 x', ['Zq9wP3mN7vB2'], '%20[secret:known]: [secret:bearer]'],
  // A `code` whose value holds a space encoded deeper than its query (`%2520`): random up to the space, as it reads once
  // a marker after it cuts it there.
  [`/go?next=code%3Dstate%3DqH8QKa_Bearer%2520vr1R3xNiK6fS6${EYJ}gA9Rldi2sDhT%2522.siggAabc123xgA9Rldi2sDhT`, ['gA9Rldi2sDhT'], '/go?next=code%3D[secret:oauth]%2522.siggAabc123x[secret:known]'],
  // An OAuth path glued to a known value: its segment ends where the value's marker will stand.
  [`/go?next=next%3D%252Fcb%253Fcode%253Dx%2526state%253Dy${PROJ}IvJpTlOMNsJS2Vz0wPSAwoMOey8qExgU1TP7ov3TKotrAd4Rhttps%3A%2F%2Fu%3A%252Ftokenp%40ss%20w0rd%26x%3D1${LF}1234abcd-5678${LF}1234abcd-5678%3A%20`, ['p@ss w0rd&x=1', `${LF}1234abcd-5678`], '/go?next=next%3D%252Fcb%253Fcode%253D[secret:oauth]%2526state%253D[secret:oauth]%3A%20'],
]

it.each(PINNED)('%s', (text, known, once) => {
  expect(scrubSecrets(text, known)).toBe(once)
  expect(failure(text, known)).toBeNull()
})

// A known follow-up, seen and not fixed yet: each row pins what the scrubber does with it today (the first scrub and the
// second), so a change to either shows here. The nightly window counts texts of its class (`isKnownFollowUp`).
const KNOWN_FOLLOW_UPS: [label: string, text: string, known: string[], once: string, twice: string][] = [
  // An OAuth name (`id_token`) in an encoded URL whose value starts with a known value: the first scrub replaces the
  // known value and keeps the rest of the value, and the second reads the name, now followed by a marker, as an OAuth
  // value and replaces the rest. Main does the same, character for character. Found by the nightly window.
  [
    'an OAuth value starting with a known value changes on a second scrub (seed -1986065026)',
    `/go?next=${ANT}CZTG2tQjbTWVvPoh2fxi%5C%22id_token%5C%22%3A%5C%22%255C%22%2F9Y3-YS2Yvx%224K%23!%2C%20OQhwG9rtTte1%2F%2F0${XOXB}8rQpUd8NW6ePJFDcset-cookie%3A%20sid%3Dabcdef123456%3B%20Path%3D%2FBearer%20YXBWFbbWwq5HM63k1IoDEunt1${PROJ}9NEsmcsaH4cmamXHM8sqD`,
    ['"/9Y3-YS2Yvx"4', 'K#!0_"!+'],
    `/go?next=[secret:anthropic]%5C%22id_token%5C%22%3A%5C%22%255C[secret:known]%23!%2C%20OQhwG9rtTte1%2F%2F0${XOXB}8rQpUd8NW6ePJFDcset-cookie%3A%20sid%3Dabcdef123456%3B%20Path%3D%2F[secret:bearer]`,
    '/go?next=[secret:anthropic]%5C%22id_token%5C%22%3A%5C%22[secret:oauth]',
  ],
]

it.each(KNOWN_FOLLOW_UPS)('known follow-up: %s', (_label, text, known, once, twice) => {
  expect(scrubSecrets(text, known)).toBe(once)
  expect(scrubSecrets(once, known)).toBe(twice)
  expect(isKnownFollowUp(text, known)).toBe(true)
})

// The CPU budget, in the deep tier (the clock is read nowhere else): a trace of 1 MB of glued texts, dense with
// secrets, names and encodings, takes at most `BUDGET` times as long as the baseline on the same text. The reads that
// make the scrubber idempotent cost more than the baseline's one pass (5.4 times in workerd, 3.3 in node, on a laptop);
// a scan gone quadratic, or a pattern tried at every character of a hit, costs far more.
const BUDGET = 8
it.runIf(DEEP)('scrubs a 1 MB trace of glued texts within 8 times the baseline\'s time', async () => {
  const parts: string[] = []
  for (let seed = 1, size = 0; size < 1_000_000; seed++) {
    const { text } = gluedCase(seeded(seed))
    parts.push(text)
    size += text.length + 1
  }
  const trace = parts.join('\n')
  const known = ['hunter2-hunter2/ab+c', 'Zq9wP3mN7vB2', 'p%40ss12']
  // workerd's clock moves only across I/O, so each timed run ends on a timer turn.
  const turn = () => new Promise((resolve) => setTimeout(resolve, 0))
  const took = await fastestOf3Async(
    async () => {
      secretSpans(trace, known)
      await turn()
    },
    async () => {
      baselineSpans(trace, known)
      await turn()
    },
    BUDGET,
  )
  console.log(`1 MB glued trace: ${took.guarded.toFixed(0)} ms, the baseline ${took.calibration.toFixed(0)} ms.`)
  expect(took.guarded / took.calibration).toBeLessThan(BUDGET)
}, 600_000)
