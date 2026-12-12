// A question's typed answer (`ownWords`, `AnswerQuestionInputSchema`). Ways it could fail, written first:
//  1. a typed answer carries a character the person can't see (a bidi control, a zero-width space, a tag character, a
//     control character), so the agent reads other words than the person saw;
//  2. cleaning drops what the person did type: a line break, a tab, an emoji's joiner or style selector, a script's joiner;
//     or keeps a run of joiners, words that read the same as fewer;
//  3. the composer's cleaned text is refused by the server (cleaning isn't stable), or the server takes text the
//     composer would have changed;
//  4. an answer is both a choice and own words, empty, or over its cap.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { runs } from './testing/prop-runs.ts'
import { AnswerQuestionInputSchema } from './contract/questions.ts'
import { QUESTION_ANSWER_MAX_CHARS, inOwnWords, ownWords, replyBody, storedAnswer, storedAnswers } from './question-answers.ts'

const HIDDEN = ['\u202E', '\u2066', '\u200B', '\u00AD', '\uFEFF', '\u{E0041}', '\u0007', '\u001B', '\u2028', '\uD800']

describe('ownWords', () => {
  it('drops what the person could not see, keeps what they typed', () => {
    for (const c of HIDDEN) expect(ownWords(`a${c}b`), JSON.stringify(c)).toBe('ab')
    expect(ownWords('  one\r\ntwo\rthree\tfour  ')).toBe('one\ntwo\nthree\tfour')
    // The joiners and emoji style selectors: a family emoji, a heart in emoji style, a Persian half-space.
    for (const kept of ['\u{1F469}\u200D\u{1F469}\u200D\u{1F467}', '\u2764\uFE0F', '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645']) expect(ownWords(kept)).toBe(kept)
  })

  it('keeps one joiner of a run, also of a run a hidden character split', () => {
    expect(ownWords('a\u200D\u200D\u200Db')).toBe('a\u200Db')
    expect(ownWords('a\u200C\u200D\u200Cb')).toBe('a\u200Cb')
    expect(ownWords('a\u200D\u200B\u200Db')).toBe('a\u200Db')
    expect(AnswerQuestionInputSchema.safeParse({ text: 'a\u200D\u200Db' }).success).toBe(false)
  })

  test.prop([fc.string({ maxLength: 60, unit: fc.constantFrom('a', ' ', '\n', '\u200C', '\u200D', '\u200B', '\uFE0F', '\u202E') })], { numRuns: runs('default') })(
    'joiner-heavy text: cleaning is stable, leaves no run of joiners, and the schema agrees with it',
    raw => {
      const clean = ownWords(raw)
      expect(ownWords(clean)).toBe(clean)
      expect(/[\u200C\u200D]{2}/.test(clean)).toBe(false)
      expect(AnswerQuestionInputSchema.safeParse({ text: clean }).success).toBe(clean.length > 0)
      if (raw !== clean) expect(AnswerQuestionInputSchema.safeParse({ text: raw }).success).toBe(false)
    },
  )

  test.prop([fc.string({ maxLength: 400, unit: 'binary' })], { numRuns: runs('default') })(
    'cleaning is stable, and the schema takes exactly the clean, non-empty text within its cap',
    raw => {
      const clean = ownWords(raw)
      expect(ownWords(clean)).toBe(clean)
      // A lone surrogate is a half character; a whole pair (an emoji) is kept.
      for (const c of HIDDEN.slice(0, -1)) expect(clean.includes(c)).toBe(false)
      expect(/\p{Cs}/u.test(clean)).toBe(false)
      expect(AnswerQuestionInputSchema.safeParse({ text: clean }).success).toBe(clean.length > 0 && clean.length <= QUESTION_ANSWER_MAX_CHARS)
      if (raw !== clean) expect(AnswerQuestionInputSchema.safeParse({ text: raw }).success).toBe(false)
    },
  )
})

describe('AnswerQuestionInputSchema', () => {
  it('takes a choice or own words, never both, never empty, never over the cap', () => {
    expect(AnswerQuestionInputSchema.safeParse({ text: 'Only the big ones' }).success).toBe(true)
    expect(AnswerQuestionInputSchema.safeParse({ text: 'x'.repeat(QUESTION_ANSWER_MAX_CHARS) }).success).toBe(true)
    expect(AnswerQuestionInputSchema.safeParse({ text: 'x'.repeat(QUESTION_ANSWER_MAX_CHARS + 1) }).success).toBe(false)
    expect(AnswerQuestionInputSchema.safeParse({ text: '' }).success).toBe(false)
    expect(AnswerQuestionInputSchema.safeParse({ choice: 'Yes', text: 'Yes' }).success).toBe(false)
    expect(AnswerQuestionInputSchema.safeParse({}).success).toBe(false)
  })

  it('what an answer stores: the option, own words (an option\'s words are that option), never own words on a connect card', () => {
    const q = { options: ['Yes', 'No'], connect: false }
    expect(storedAnswer(q, { choice: 'No' })).toBe('No')
    expect(storedAnswer(q, { choice: 'Maybe' })).toBeNull()
    expect(storedAnswer(q, { text: 'Only on weekdays' })).toBe('Only on weekdays')
    expect(storedAnswer(q, { text: 'Yes' })).toBe('Yes')
    expect(storedAnswer(q, { text: ' Yes' })).toBeNull()
    expect(storedAnswer({ ...q, connect: true }, { text: 'Later' })).toBeNull()
    expect(storedAnswer({ ...q, connect: true }, { text: 'No' })).toBe('No')
  })

  it('an answer is own words only when it is none of the options', () => {
    expect(inOwnWords({ answer: 'Yes', options: ['Yes', 'No'] })).toBe(false)
    expect(inOwnWords({ answer: 'Only some', options: ['Yes', 'No'] })).toBe(true)
    expect(inOwnWords({ answer: null, options: ['Yes', 'No'] })).toBe(false)
  })
})

// #1690: a card of several questions takes one answer per question, in order, each by its own question's rules.
describe('storedAnswers', () => {
  const steps = [{ options: ['A', 'B'] }, { options: ['C', 'D', 'E'] }, { options: ['F', 'G'] }]
  test.prop([fc.array(fc.oneof(fc.constantFrom('A', 'B', 'C', 'D', 'E', 'F', 'G').map(c => ({ choice: c })), fc.constantFrom('x y', 'C').map(t => ({ text: t }))), { minLength: 0, maxLength: 6 })], { numRuns: runs('default') })(
    'stores one answer per question exactly when every answer is its own question\'s, else nothing',
    given => {
      const out = storedAnswers(steps, false, { answers: given })
      const each = given.map((a, i) => (steps[i] === undefined ? null : storedAnswer({ options: steps[i]!.options, connect: false }, a)))
      const fits = given.length === steps.length && each.every(x => x !== null)
      expect(out).toEqual(fits ? each : null)
      // The route's schema takes 2 to 5 answers: the count alone never makes a card's answer.
      expect(AnswerQuestionInputSchema.safeParse({ answers: given }).success).toBe(given.length >= 2 && given.length <= 5)
    },
  )
  it('one question takes one answer, never a list; a card never takes one answer', () => {
    expect(storedAnswers([{ options: ['A', 'B'] }], false, { choice: 'A' })).toEqual(['A'])
    expect(storedAnswers([{ options: ['A', 'B'] }], false, { answers: [{ choice: 'A' }] })).toBeNull()
    expect(storedAnswers(steps, false, { choice: 'A' })).toBeNull()
  })
  it("the app's reply is the route's body", () => {
    expect(replyBody('A')).toEqual({ choice: 'A' })
    expect(replyBody({ text: 'my words' })).toEqual({ text: 'my words' })
    expect(replyBody({ answers: ['A', { text: 'my words' }] })).toEqual({ answers: [{ choice: 'A' }, { text: 'my words' }] })
  })
})
