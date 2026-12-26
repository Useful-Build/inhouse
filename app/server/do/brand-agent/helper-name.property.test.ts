// A helper's name and finding are the main agent's own words, shown in the chat's helper rows (map-events.ts
// `helperName` and `helperSummary`). Ways they can fail, written down first:
//  1. a name the chat event's schema refuses (over its cap, empty), so the browser skips the helper's start;
//  2. a control or format character (a bidi mark, a zero-width space, a line break) reaches the row;
//  3. a cut splits a surrogate pair, or a name that fits is changed beyond its spaces;
//  4. cleaning twice gives something else than cleaning once;
//  5. a finding keeps markdown marks, a known secret, or is past its cap;
//  6. an empty result gives a finding;
//  7. a finding stops inside a bracket the sentence goes on after, or runs past a sentence held whole in one.
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { HELPER_NAME_MAX_CHARS, HELPER_SUMMARY_MAX_CHARS, ChatEventSchema } from '../../../shared/contract/runs.ts'
import { runs } from '../../../shared/testing/prop-runs.ts'
import { helperName, helperSummary } from './map-events.ts'

const TURN = 't_Aaaaaaaaaaaaaaaaaaaaaa'
/** A surrogate half without its pair. */
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
/** Words with the characters that matter here mixed in: spaces, line breaks, bidi and zero-width marks, emoji. */
const words = fc.array(fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 12 }),
  fc.constantFrom(' ', '\t', '\n', '\u2028', '\u202e', '\u200b', '\u0000', '\u{1F642}', '\u00e9', '<b>'),
), { maxLength: 40 }).map(xs => xs.join(''))

test.prop([fc.oneof(words, fc.string({ unit: 'binary', maxLength: 200 }))], { numRuns: runs('default') })(
  'a helper name is null or a clean name the chat event takes, and cleaning it again keeps it',
  (description) => {
    const name = helperName(description)
    if (name === null) return
    // 1: the event's own schema takes it.
    expect(ChatEventSchema.safeParse({ type: 'helper.started', turnId: TURN, helperId: 'toolu_1', name, work: 'reading' }).success).toBe(true)
    expect(name.length).toBeLessThanOrEqual(HELPER_NAME_MAX_CHARS)
    // 2: no control, format or line separator character, no space at its ends and no run of spaces.
    expect(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)).toBe(false)
    expect(name).toBe(name.trim())
    expect(/\s\s/.test(name)).toBe(false)
    // 3: whole code points: a pair the input had stays whole.
    if (!LONE.test(description)) expect(LONE.test(name)).toBe(false)
    // A name that fits is the words with their spaces made one; a longer one is their start, then "…".
    const spaced = description.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()
    if (spaced.length <= HELPER_NAME_MAX_CHARS) expect(name).toBe(spaced)
    else {
      expect(name.endsWith('…')).toBe(true)
      expect(spaced.startsWith(name.slice(0, -1))).toBe(true)
    }
    // 4.
    expect(helperName(name)).toBe(name)
  },
)

const KNOWN = 'wrk-secret-value-9f8e7d6c5b'
/** Words with the markdown, control marks and a known secret that matter here mixed in. */
const findingWords = fc.array(fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 12 }),
  fc.constantFrom(
    ' ', '\n', '\t', '\u202e', '\u200b', '\u0000', '\u{1F642}',
    '# ', '## ', '**', '__', '~~', '*', '_', '`', '```', '~~~', '- ', '+ ', '1. ', '> ',
    '(', ')', '. ', 'a.m. ', 'word '.repeat(9), '| ',
    '[link](https://example.test/a.b)', '![img](https://example.test/a.png)', '[ref][1]', KNOWN,
  ),
), { maxLength: 40 }).map(xs => xs.join(''))

test.prop([fc.oneof(findingWords, fc.string({ unit: 'binary', maxLength: 300 }))], { numRuns: runs('default') })(
  'a helper finding is null or a clean one-line finding the chat event takes, with no markdown or known secret',
  (result) => {
    const summary = helperSummary(result, [KNOWN])
    if (summary === null) return
    // 1: the event's own schema takes it, within the cap.
    expect(ChatEventSchema.safeParse({ type: 'helper.ended', turnId: TURN, helperId: 'toolu_1', outcome: 'done', summary }).success).toBe(true)
    expect(summary.length).toBeLessThanOrEqual(HELPER_SUMMARY_MAX_CHARS)
    // 2: no control or format character, no space at its ends and no run of spaces.
    expect(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(summary)).toBe(false)
    expect(summary).toBe(summary.trim())
    expect(/\s\s/.test(summary)).toBe(false)
    // 5: no markdown marks and no known secret.
    expect(summary).not.toContain(KNOWN)
    expect(summary).not.toMatch(/\*\*|__|~~|`/)
    expect(summary).not.toMatch(/!?\[[^\]]*\]\([^)]*\)/)
    expect(summary).not.toMatch(/^\s{0,3}#{1,6}\s/)
    expect(summary).not.toMatch(/^\s*(?:[-*+]|\d+[.)])\s/)
    // 4: cleaning twice gives the same finding.
    expect(helperSummary(summary, [KNOWN])).toBe(summary)
  },
)

test.each([
  [`${KNOWN}()`, '[secret:known] ()'],
  [`${KNOWN}(x)`, '[secret:known] (x)'],
  [`[${KNOWN}](x)`, '[secret:known]'],
  [`[[${KNOWN}]](x)`, '[[[secret:known]]](x)'],
  [`[${KNOWN}]()`, '[secret:known]'],
  [`!${KNOWN}()`, 'secret:known'],
  [`!${KNOWN}(((x)))`, '![secret:known] (((x)))'],
  // Split by markdown, so the secret is only whole, and hidden, after the strip.
  [`wrk-**secret-value-9f8e7d6c5b**(x)`, '[secret:known] (x)'],
  ['[a](((b)))', '[a] (((b)))'],
  // Emphasis over a line break: the strip runs while the break is still there, so the joined line is stripped again.
  ['a _b\nc_ d', 'a b c d'],
  ['_[link](https://example.test/a.b)\n!_', '_link'],
])('a finding keeps no link or image shape once a secret is hidden: %j', (result, finding) => {
  expect(helperSummary(result, [KNOWN])).toBe(finding)
  expect(helperSummary(finding, [KNOWN])).toBe(finding)
})

test.each([`a[${KNOWN}]b(c)`, `(${KNOWN})[x]`])('a secret with brackets of its own is hidden whole: %j', (secret) => {
  expect(helperSummary(`Key ${secret}(x) set.`, [secret])).toBe('Key [secret:known] (x) set.')
})

test('a secret the strip over a joined line would join stays scrubbed, and the finding is stable', () => {
  // The joined line holds the secret split by the emphasis closer; stripping that emphasis joins it whole, so
  // the scrub after the strip is what hides it.
  const secret = 'wrk-secret.value'
  const finding = helperSummary('a _b\nx wrk-secret_.value_ d.', [secret])!
  expect(finding).toBe('a b x [secret:known] d.')
  expect(finding).not.toContain(secret)
  expect(helperSummary(finding, [secret])).toBe(finding)
})

const plainWords = fc.array(fc.constantFrom('refunds', 'rose', '$27.96', 'Monday'), { minLength: 1, maxLength: 12 }).map(xs => xs.join(' '))
test.prop([fc.array(fc.tuple(plainWords, plainWords), { minLength: 1, maxLength: 8 })], { numRuns: runs('default') })(
  'a long finding is never cut inside a bracket',
  (parts) => {
    const summary = helperSummary(parts.map(([out, inside]) => `${out} (${inside})`).join(' '))!
    expect(summary.split('(').length).toBe(summary.split(')').length)
  },
)

test('an empty result has no helper finding', () => {
  expect(helperSummary('')).toBeNull()
})

/** A few plain words, a capital first. */
const clause = fc.array(fc.constantFrom('orders', 'refunds', 'stock', 'rose', 'fell'), { minLength: 1, maxLength: 4 }).map(ws => ws.join(' ').replace(/^./, c => c.toUpperCase()))
const pair = fc.constantFrom(['(', ')'], ['[', ']'], ['{', '}'])

test.prop([clause, clause, clause, pair, fc.constantFrom('.', '!', '?')], { numRuns: runs('default') })(
  'a stop just inside a bracket ends the finding only when the bracket holds the whole sentence (7)',
  (before, within, after, [open, close], stop) => {
    const aside = `${open}${within}${stop}${close}`
    expect(helperSummary(`${before} ${aside} ${after}. Next one.`)).toBe(`${before} ${aside} ${after}.`)
    expect(helperSummary(`${aside} ${after}.`)).toBe(aside)
  },
)
