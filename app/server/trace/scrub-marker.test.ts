// Markers (scrub-marker.ts): text counts as one only when its word is a kind the scrubber writes. Everything here is invented.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { baselineSpans } from './scrub-baseline.ts'
import { gluedCase, seeded } from './scrub-glued.ts'
import { knownNeedles } from './scrub-known.ts'
import { KINDS, marker } from './scrub-marker.ts'
import { scrubDeep, scrubSecrets, secretSpans } from './scrub.ts'

// Samples are put together by these, never written whole: the stylesheet build reads every source file for class names,
// and a name and a value joined by a colon in square brackets is one.
const open = (rest: string): string => '[' + 'secret:' + rest
const fake = (word: string): string => open(word) + ']'
const KNOWN = marker('known')
const CREDENTIAL = marker('credential')

const WORD = 'plum_orchard_lane'
// Two halves around a `]`, as a value that holds one.
const HEAD = 'plum_orchard'
const SPLIT = `${HEAD}]lane-42`

describe('a marker counts only when it names a kind the scrubber writes', () => {
  // `secret:` is a credential's name of its own, so a value after it that is shaped like one goes as a credential.
  it.each([
    ['alone', fake(WORD), [WORD], fake(CREDENTIAL)],
    ['letters only', fake('plumorchard'), ['plumorchard'], fake(KNOWN)],
    ['in a sentence', `before ${fake(WORD)} after`, [WORD], `before ${fake(CREDENTIAL)} after`],
    ['percent-encoded', `x=%5Bsecret%3A${WORD}%5D&y=1`, [WORD], `x=%5Bsecret%3A${KNOWN}%5D&y=1`],
    ['beside a `%`', `100% ${fake(WORD)}`, [WORD], `100% ${fake(KNOWN)}`],
    ['after a word of its own', fake(`my_${WORD}`), [WORD], fake(CREDENTIAL)],
    ['a value that runs past the bracket', `${open(SPLIT)} end`, [SPLIT], `${open(CREDENTIAL)} end`],
    ['a value that runs past the bracket, beside a `%`', `100% ${open(SPLIT)} end`, [SPLIT], `100% ${open(KNOWN)} end`],
    ['a value cut short after the bracket', fake(HEAD), [SPLIT], open(KNOWN)],
    ['a quoted credential', `{"password":"${fake('plum')}"}`, [], `{"password":"${CREDENTIAL}"}`],
  ])('replaces a value in brackets with another word: %s', (_label, text, known, expected) => {
    const once = scrubSecrets(text, known)
    expect(once).toBe(expected)
    expect(scrubSecrets(once, known)).toBe(once)
  })

  it.each(KINDS)('leaves a real %s marker alone, also when its word is a known value', (kind) => {
    const real = marker(kind)
    for (const text of [real, `a ${real} b`, `{"password":"${real}"}`, `password=${real}`, `%20${real}`]) {
      expect(scrubSecrets(text, [WORD, 'credential', 'anthropic', 'private_key']), text).toBe(text)
    }
    expect(scrubDeep({ note: real }, [WORD])).toEqual({ note: real })
  })

  // A value that is part of a kind's own word stays in the marker that names the kind.
  const lowerWord = fc.stringMatching(/^[a-z_]{8,24}$/).filter((w) => !KINDS.some((kind) => kind.includes(w)))
  const splitValue = fc.tuple(fc.stringMatching(/^[a-z_]{0,16}$/), fc.stringMatching(/^[A-Za-z0-9-]{8,16}$/))
    .filter(([head]) => !KINDS.some((kind) => kind.endsWith(head) && head !== ''))
    .map(([head, tail]) => `${head}]${tail}`)
  const wrapper = fc.constantFrom<(v: string) => string>(
    (v) => fake(v),
    (v) => open(v),
    (v) => fake(`my_${v}`),
    (v) => fake(fake(v)),
    (v) => KNOWN + fake(v) + marker('oauth'),
    (v) => `{"note":"${fake(v)}"}`,
    (v) => `100% ${fake(v)} sure`,
    (v) => `/go?next=${encodeURIComponent(fake(v))}`,
  )
  test.prop([fc.oneof(lowerWord, splitValue), wrapper], { numRuns: runs('default') })('no known value stays whole, whatever brackets hold it', (value, wrap) => {
    const once = scrubSecrets(wrap(value), [value])
    expect(once).not.toContain(value)
    expect(once).not.toContain(encodeURIComponent(value))
    expect(scrubSecrets(once, [value])).toBe(once)
  })

  // The glued texts of scrub.differential.test.ts, each marker's word swapped for one that is no kind.
  test.prop([fc.integer({ min: 1, max: 200_000 })], { numRuns: runs('default') })('replaces all the baseline replaced around brackets with another word', (seed) => {
    const { text: glued, known } = gluedCase(seeded(seed))
    const text = `${glued.replace(/(secret(?::|%3A|%253A))(?:oauth|known|bearer)/gi, `$1${WORD}`)} ${fake(WORD)}`
    const all = [...known, WORD]
    const replaced = new Uint8Array(text.length)
    for (const s of secretSpans(text, all)) replaced.fill(1, s.start, s.end)
    for (const b of baselineSpans(text, all)) expect(replaced.subarray(b.start, b.end), text).not.toContain(0)
    const once = scrubSecrets(text, all)
    expect(once).not.toContain(WORD)
    expect(scrubSecrets(once, all), text).toBe(once)
  })
})

describe('a known value that ends in the start of a marker', () => {
  it.each(['[', '[s', '[secret', open(''), open('kn'), '[['])('is replaced up to that end: %s', (tail) => {
    const value = `Plum-4821-lane${tail}`
    for (const [text, expected] of [
      [`the key is ${value} today`, `the key is ${KNOWN}${tail} today`],
      [`${value}${marker('oauth')}`, `${KNOWN}${tail}${marker('oauth')}`],
      [`${value} and ${value}`, `${KNOWN}${tail} and ${KNOWN}${tail}`],
    ] as const) {
      const once = scrubSecrets(text, [value])
      expect(once, text).toBe(expected)
      expect(scrubSecrets(once, [value]), text).toBe(once)
    }
  })

  it.each(['K#!0_"!+', 'hunter2-hunter2/ab+c', 'G3pVxo%L7k', 'K#Ab%41%42%43%44', 'pässwörd-secret'])('is looked for exactly as the value without that end is: %s', (value) => {
    for (const tail of ['[', open(''), open('credentia')]) expect(new Set(knownNeedles([value + tail]))).toEqual(new Set(knownNeedles([value])))
  })

  it('is left out when what comes before is under the minimum length, which would replace ordinary words', () => {
    expect(scrubSecrets('an orchard, orchard[', ['orchard['])).toBe('an orchard, orchard[')
  })
})
