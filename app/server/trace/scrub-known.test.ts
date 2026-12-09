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

it('takes no needle shorter than the minimum, a decoded form included', () => {
  // `%41%42%43` is 9 characters as written and `ABC` decoded: that would replace the word anywhere. Such a value is
  // found only as written, so inside a percent-encoded text its decoded form stays (`K#+\\%0aA` is 7 characters there).
  expect(knownNeedles(['%41%42%43']).filter((n) => n.length < 8)).toEqual([])
  expect(scrub('ABC and %41%42%43', ['%41%42%43'])).toBe('ABC and [secret:known]')
  expect(scrub(`/go?next=${encodeURIComponent('said K#+\\%0aA')}`, ['K#+\\%0aA'])).toBe('/go?next=said%20K%23%2B%5C%250aA')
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
