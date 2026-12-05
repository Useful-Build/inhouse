// Ways the clean-up can go wrong, written first:
//  1. a normal word changes (a word that holds a digit word, "someone", "phone", or one digit word in prose);
//  2. a spoken id doesn't become digits, or loses the punctuation after it;
//  3. spacing changes, or the text isn't the same when cleaned twice.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { cleanDictation } from './clean.ts'

describe('examples', () => {
  it.each([
    ['order four eight two one three', 'order 48213'],
    ['Order four eight two one three.', 'Order 48213.'],
    ['hash four eight two', '#482'],
    ['Hash four', '#4'],
    ['send order four eight to Sam', 'send order 48 to Sam'],
    ['SKU two two seven', 'SKU 227'],
    ['call nine one one now', 'call 911 now'],
    ['check ticket one two, please', 'check ticket 12, please'],
    ['a  b', 'a  b'],
  ])('%s -> %s', (from, to) => expect(cleanDictation(from)).toBe(to))

  it.each([
    'I need one box',
    'one two',
    'one, two, three apples',
    'order one',
    'hash browns for two',
    'someone phoned at nine',
    'we sold three and four of them',
    'Order 48213 shipped',
    '',
  ])('leaves "%s" alone', text => expect(cleanDictation(text)).toBe(text))
})

const DIGIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'] as const
const PROSE = ['the', 'a', 'order', 'shipped', 'someone', 'phone', 'onerous', 'tone', 'hash', 'browns', 'to', 'Sam', 'refund', 'ten', 'twelve', 'dozen', 'ones', 'weight', 'nine-lives']
const prose = fc.array(fc.constantFrom(...PROSE), { maxLength: 8 }).map(w => w.join(' '))

describe('properties', () => {
  test.prop([fc.array(fc.constantFrom(...PROSE.filter(w => w !== 'hash' && w !== 'order')), { maxLength: 12 })])('prose with no digit word comes back exactly', words => {
    const text = words.join(' ')
    expect(cleanDictation(text)).toBe(text)
  })
  test.prop([fc.array(fc.string(), { maxLength: 6 }).map(w => w.join(' '))])('text with no digit word at all comes back exactly', raw => {
    const text = raw.replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine)\b/gi, 'x')
    expect(cleanDictation(text)).toBe(text)
  })
  test.prop([prose, fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 3, maxLength: 10 })])('a run of three or more spoken digits becomes those digits, around it unchanged', (around, digits) => {
    const run = digits.map(d => DIGIT_WORDS[d]).join(' ')
    // A neutral word before and after, so the run is bounded by prose.
    expect(cleanDictation(`go ${run} ${around}`.trimEnd())).toBe(`go ${digits.join('')} ${around}`.trimEnd())
  })
  test.prop([fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 1, maxLength: 8 })])('"hash" before spoken digits becomes #digits', digits => {
    expect(cleanDictation(`hash ${digits.map(d => DIGIT_WORDS[d]).join(' ')}`)).toBe(`#${digits.join('')}`)
  })
  test.prop([fc.array(fc.oneof(fc.constantFrom(...PROSE), fc.constantFrom(...DIGIT_WORDS)), { maxLength: 14 }).map(w => w.join(' '))])('cleaning twice is cleaning once, and it never grows the text', text => {
    const once = cleanDictation(text)
    expect(cleanDictation(once)).toBe(once)
    expect(once.length).toBeLessThanOrEqual(text.length)
  })
})
