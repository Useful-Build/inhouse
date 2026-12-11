// Known values (scrub-known.ts) as the scrubber finds them around other secrets: never less than a scan without them.
import { fc, test } from '@fast-check/vitest'
import { expect, it } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { knownNeedles, needleIndex, needleReach } from './scrub-known.ts'
import { scrubSecrets } from './scrub.ts'

// Vendor-shaped values are joined at run time so the repo's own secret scanning doesn't take a fake key for a real one.
const GHP = ['gh', 'p_aaaaaaaaaaaaaaaaa'].join('')
const ANT = ['sk-', 'ant-'].join('')
const XOXB = ['xo', 'xb-'].join('')
const JWT = ['ey', 'Jd74U.BDFq.'].join('')
const PEM = ['-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', '-----END PRIVATE KEY-----'].join('\n')

it.each([
  // The start of a known value cut at the end of a percent-encoded text goes with the secret glued in front of it.
  ['a vendor key glued to a cut known value', `%20 ${GHP}h1234567ZZ`, ['h1234567ZZZZZZZZZ'], '%20 [secret:api_key]'],
  ['a Bearer token glued to a cut known value', 'x%20Bearer abcdefgh1234567ZZ', ['h1234567ZZZZZZZZZ'], 'x%20[secret:bearer]'],
  ['a password glued to a cut known value', 'q=%20 password: abch1234567ZZ', ['h1234567ZZZZZZZZZ'], 'q=%20 password: [secret:credential]'],
  // A hit that stops inside a known value runs to the value's end. The rest of the word goes with the value, as it does
  // after any known value, and a name or URL glued on there is still read: its value goes too.
  ['a name glued after a known value', '\\"-----BEGIN PRIVATE KEY-----\\nAA0+ K#!0_\\"!+password=hunter2', ['K#!0_"!+'], '\\"[secret:private_key]=[secret:credential]'],
  ['a URL glued after a known value', '\\"-----BEGIN PRIVATE KEY-----\\nAA0+ K#!0_\\"!+postgres://u:pw1234@db', ['K#!0_"!+'], '\\"[secret:private_key]://u:[secret:credential]@db'],
  // A known value across a credential name and its separator: read with the name, its value replaced or not.
  ['a known value across a name whose value is a marker', 'a-xxxxxxxx-token: [secret:x]', ['xxxxxxxx-token: '], 'a-[secret:known][secret:x]'],
  ['a known value across a name with a value', 'a-xxxxxxxx-token: abc123x', ['xxxxxxxx-token: '], 'a-[secret:known]'],
  // Where a hit ran to a known value's end: a name glued on is still read, even one starting mid-word, and the rest of
  // the word goes with the value.
  ['a name starting mid-word after a known value', `${ANT}3MG3pVxo%25L7k6token%3amod5xv`, ['G3pVxo%L7k'], '[secret:anthropic]%3a[secret:credential]'],
  ['a name after a dot after a known value', `${JWT}pNh3TamR%22N9H_.token%3ATc253D`, ['pNh3TamR"N9H_'], '[secret:jwt].token%3A[secret:credential]'],
  ['a name starting with _ after a known value', `${XOXB}mLOE7D0c%22Hqjl+B5%22CE-_token="}`, ['c"Hqjl B5"CE-'], '[secret:api_key]="[secret:credential]'],
  ['the word after a known value a key ran into', `token=Gf"#zoKYsAFu${GHP}6qlTof-jKVn`, ['qlTof-jKV', 'Gf"#zoKYsAFu'], 'token=[secret:credential]'],
  ['the word after a known value, through a Bearer token', 'sv73DebcF%2BUD.Gsv73DebcF%2BUD.G-Bearer%20vr1R3xNiK6fS6eyJ', ['sv73DebcF+UD.G'], '[secret:known]'],
  ['the word after a known value, through a key block', `Bearer eQly1clw1Usi0Bm1%5CfF${PEM}`, ['Usi0Bm1\\f'], '[secret:bearer]'],
  ['the word after a known value, through the next one', 'Jwg9FJ9"Jwg9FJ9"RJwg9FJ9""', ['Jwg9FJ9"'], '[secret:known]"'],
  // A percent-encoded value past ASCII takes the rest of its word, which may be the start of the next one: that one goes too.
  ['an encoded value glued to its plain text', 'p%c3%a4ssw%c3%b6rd-secretpässwörd-secret x', ['pässwörd-secret'], '[secret:known] x'],
  ['an encoded value glued to its plain text, in upper case', 'p%C3%A4ssw%C3%B6rd-secretpässwörd-secret%x', ['pässwörd-secret'], '[secret:known]%x'],
  ['an encoded value glued to its plain text, after a word', 'a p%c3%a4ssw%c3%b6rd-secretpässwörd-secret x', ['pässwörd-secret'], 'a [secret:known] x'],
  ['an encoded value glued to itself', 'p%C3%A4ssw%C3%B6rd-secretp%C3%A4ssw%C3%B6rd-secret x', ['pässwörd-secret'], '[secret:known] x'],
  ['a value whose word tail takes the next one\'s start', 'p@ss-word1p@ss-word1 %20', ['p@ss-word1'], '[secret:known] %20'],
  // A known value that is a marker's own word is never found inside the marker the first scrub left.
  ['a known value that is a marker word', 'password=hunter2 credential x', ['credential'], 'password=[secret:credential] [secret:known] x'],
  ['a known value that is a marker word, in encoded text', 'password=hunter2 credential x%20', ['credential'], 'password=[secret:credential] [secret:known] x%20'],
  ['a known value decoding to a marker word', 'password=hunter2 known %6B%6E%6F%77%6E', ['%6B%6E%6F%77%6E'], 'password=[secret:credential] [secret:known] [secret:known]'],
  // A known value found before decoding still counts as the token it is glued into: as it does in text without a `%`.
  ['a token glued in front of a known value, in encoded text', 'Bearer PREFIXhunter2hunter2 %20', ['hunter2hunter2'], '[secret:bearer] %20'],
  ['a token glued in front of a known value, in JSON with a `%`', '{"a":"Bearer PREFIXhunter2hunter2","b":"%20"}', ['hunter2hunter2'], '{"a":"[secret:bearer]","b":"%20"}'],
  // A known value holding `%XX`, shown JSON-escaped: the text is decoded before the scan, so it is found escaped, then decoded.
  ['a known value holding `%XX`, JSON-escaped', 'K#%00 \\\\.0 ^', ['K#%00 \\.0 ^'], '[secret:known]'],
])('%s', (_label, text, known, expected) => {
  const once = scrubSecrets(text, known)
  expect(once).toBe(expected)
  expect(scrubSecrets(once, known)).toBe(once)
})

const scrub = (text: string, known: readonly string[]): string => scrubSecrets(text, known)

it('replaces a known value that holds a literal `%XX`, JSON-escaped and URL-encoded once or twice', () => {
  // The text's decoding decodes the value's own `%XX` too, so each needle is also matched as decoding reads it.
  const once = (t: string) => `/go?next=${encodeURIComponent(t)}`
  const twice = (t: string) => once(`/in?x=${encodeURIComponent(t)}`)
  const literalPercent: [value: string, wrap: (t: string) => string, out: string][] = [
    ['K#%00" $_+a.', once, '/go?next=said%20[secret:known]%20twice'],
    ['K#+\\%0aAbc', once, '/go?next=said%20[secret:known]%20twice'],
    ['K#A-xy%00\\', twice, '/go?next=%2Fin%3Fx%3Dsaid%2520[secret:known]%2520twice'],
  ]
  for (const [value, wrap, expected] of literalPercent) {
    const out = scrub(wrap(`said ${JSON.stringify(value).slice(1, -1)} twice`), [value])
    expect(out, value).toBe(expected)
    expect(scrub(out, [value]), value).toBe(out)
  }
})

it('replaces a known value that holds `%XX`, cut at any of its characters from the eighth, written or encoded', () => {
  // Decoded with the text around it, the value's own `%XX` reads as one character (`K#Ab%41%42` is `K#AbAB`), so the
  // cut is looked for before each decoding too, and one inside a `%XX` the value holds counts its characters up to the cut.
  for (const value of ['K#Ab%41%42%43%44', 'K#abcd%41xyz12']) {
    for (let cut = 8; cut <= value.length; cut++) {
      const piece = value.slice(0, cut)
      for (const [text, expected] of [[`said%20${piece}`, 'said%20[secret:known]'], [`/go?next=said%20${encodeURIComponent(piece)}`, '/go?next=said%20[secret:known]']]) {
        const out = scrub(text!, [value])
        expect(out, text).toBe(expected)
        expect(scrub(out, [value]), text).toBe(out)
      }
    }
  }
})

it('replaces a known value with a character past ASCII, percent-encoded in either case, once or twice', () => {
  // Decoding undoes only ASCII escapes: the value's UTF-8 bytes stay `%XX` in the text the scan reads.
  const value = 'pässwörd-secret'
  const encoded = encodeURIComponent(value)
  const cases: [text: string, out: string][] = [
    [`x=${encoded}&y=1`, 'x=[secret:known]&y=1'],
    [`x=${encoded.toLowerCase()}&y=1`, 'x=[secret:known]&y=1'],
    [`/go?next=${encodeURIComponent(`/in?x=${encoded}`)}`, '/go?next=%2Fin%3Fx%3D[secret:known]'],
    [`said ${value} twice`, 'said [secret:known] twice'],
  ]
  for (const [text, expected] of cases) {
    const out = scrub(text, [value])
    expect(out, text).toBe(expected)
    expect(scrub(out, [value]), text).toBe(out)
  }
  expect(scrub(`x=${encodeURIComponent('K#😀secret')}&y`, ['K#😀secret'])).toBe('x=[secret:known]&y')
})

it('replaces a known value\'s decoded text at any length, and its `%XX` read with the text around it from the minimum', () => {
  // `p%40ss12` may be an encoded password: `p@ss12` is the secret wherever it stands, written, encoded or in a form body.
  const encodedPassword: [text: string, out: string][] = [
    ['login with p@ss12 ok', 'login with [secret:known] ok'],
    ['/go?next=note%20p%2540ss12%20here', '/go?next=note%20[secret:known]%20here'],
    ['/go?next=note%20p%40ss12%20here', '/go?next=note%20[secret:known]%20here'],
    ['a=1&b=login+with+p%40ss12+ok', 'a=1&b=login+with+[secret:known]+ok'],
    ['{"pw":"x p@ss12"}', '{"pw":"x [secret:known]"}'],
  ]
  for (const [text, expected] of encodedPassword) {
    const out = scrub(text, ['p%40ss12'])
    expect(out, text).toBe(expected)
    expect(scrub(out, ['p%40ss12']), text).toBe(out)
  }
  expect(scrub('ABC and %41%42%43', ['%41%42%43'])).toBe('[secret:known] and [secret:known]')
  expect(scrub(`/go?next=${encodeURIComponent('said K#+\\%0aA')}`, ['K#+\\%0aA'])).toBe('/go?next=said%20[secret:known]')
  // A literal `%XX` read with the text around it is a reading of the value, not the value: one that reads shorter than
  // the minimum would replace a word anywhere (`%2541%2541%2541` read twice is `AAA`).
  expect(knownNeedles(['%2541%2541%2541'])).toContain('%41%41%41')
  expect(knownNeedles(['%2541%2541%2541'])).not.toContain('AAA')
})

// The automaton against a plain search, over a small alphabet (surrogate halves and `%` included) so needles overlap,
// repeat into themselves and share prefixes.
const needleChars = fc.constantFrom('a', 'b', 'c', '\uD83D', '\uDE00', '%')
test.prop([fc.array(fc.string({ unit: needleChars, minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 6 }), fc.string({ unit: needleChars, maxLength: 40 })], {
  numRuns: runs('default'),
})('finds every needle occurrence a plain search finds', (needles, text) => {
  const sorted = [...needles].sort((a, b) => b.length - a.length)
  const want = new Int32Array(text.length)
  for (let i = 0; i < text.length; i++) for (const n of sorted) if (text.startsWith(n, i)) want[i] = Math.max(want[i]!, i + n.length)
  for (let i = 1; i < text.length; i++) want[i] = Math.max(want[i]!, want[i - 1]!)
  expect([...needleReach(text, needleIndex(sorted))]).toEqual([...want])
})
