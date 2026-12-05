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
    ['SKU two two seven', 'SKU 227'],
    ['please refund order nine one one now', 'please refund order 911 now'],
    ['check ticket one two three, please', 'check ticket 123, please'],
    ['a  b', 'a  b'],
  ])('%s -> %s', (from, to) => expect(cleanDictation(from)).toBe(to))

  it.each([
    'I need one box',
    'one two',
    'one two three go',
    'Three two one, go!',
    'give me five six seven minutes',
    'the orders one two and three',
    'I gave ticket one two people',
    'send order four eight to Sam',
    'order four eight two)',
    'order one two three twenty',
    'order four eight two one hundred',
    'order one two three oh four',
    'order one two three double four',
    'order one two three four-teen',
    'order one two three twenty-one',
    'order one two three nineteen-ninety',
    'order four eight two ten',
    'order one two three 4',
    'order one two three, four',
    'hash four twenty',
    'order one',
    'hash browns for two',
    'someone phoned at nine',
    'we sold three and four of them',
    'Order 48213 shipped',
    '',
  ])('leaves "%s" alone', text => expect(cleanDictation(text)).toBe(text))

  it('converts a run followed by an ordinary word or by punctuation', () => {
    expect(cleanDictation('order one two three go')).toBe('order 123 go')
    expect(cleanDictation('SKU two two seven quantity five')).toBe('SKU 227 quantity five')
    expect(cleanDictation('order one two three, four')).toBe('order one two three, four')
    expect(cleanDictation('order one two three? yes')).toBe('order 123? yes')
  })
})

const DIGIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'] as const
const PROSE = ['the', 'a', 'order', 'shipped', 'someone', 'phone', 'onerous', 'tone', 'hash', 'browns', 'to', 'Sam', 'refund', 'ten', 'twelve', 'dozen', 'ones', 'weight', 'nine-lives']

describe('properties', () => {
  const FILLER = PROSE.filter(w => w !== 'hash' && w !== 'order')
  test.prop([fc.array(fc.constantFrom(...FILLER), { maxLength: 12 })])('prose with no digit word comes back exactly', words => {
    const text = words.join(' ')
    expect(cleanDictation(text)).toBe(text)
  })
  test.prop([fc.array(fc.string(), { maxLength: 6 }).map(w => w.join(' '))])('text with no digit word at all comes back exactly', raw => {
    const text = raw.replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine)\b/gi, 'x')
    expect(cleanDictation(text)).toBe(text)
  })
  test.prop([fc.array(fc.constantFrom(...FILLER), { maxLength: 5 }), fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 1, maxLength: 10 }), fc.array(fc.constantFrom(...FILLER), { maxLength: 5 })])('a digit run that does not follow an id word comes back byte for byte', (before, digits, after) => {
    const text = [...before, ...digits.map(d => DIGIT_WORDS[d]), ...after].join(' ')
    expect(cleanDictation(text)).toBe(text)
  })
  test.prop([fc.constantFrom('order', 'Order', 'number', 'SKU', 'invoice', 'ticket', 'id'), fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 3, maxLength: 10 })])('three or more spoken digits right after an id word become those digits', (id, digits) => {
    expect(cleanDictation(`${id} ${digits.map(d => DIGIT_WORDS[d]).join(' ')} go`)).toBe(`${id} ${digits.join('')} go`)
  })
  test.prop([fc.constantFrom('order', 'ticket', 'SKU'), fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 1, maxLength: 2 })])('one or two spoken digits after an id word stay words', (id, digits) => {
    const text = `${id} ${digits.map(d => DIGIT_WORDS[d]).join(' ')} go`
    expect(cleanDictation(text)).toBe(text)
  })
  test.prop([fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 1, maxLength: 8 })])('"hash" before spoken digits becomes #digits', digits => {
    expect(cleanDictation(`hash ${digits.map(d => DIGIT_WORDS[d]).join(' ')}`)).toBe(`#${digits.join('')}`)
  })
  test.prop([fc.constantFrom('order', 'hash'), fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 3, maxLength: 6 }), fc.constantFrom('twenty', 'hundred', 'oh', 'double', 'fourteen', 'sixty', 'ten', 'twenty-one')])('a run another number word follows is left whole', (id, digits, more) => {
    const text = `${id} ${digits.map(d => DIGIT_WORDS[d]).join(' ')} ${more}`
    expect(cleanDictation(text)).toBe(text)
  })
  test.prop([fc.array(fc.oneof(fc.constantFrom(...PROSE), fc.constantFrom(...DIGIT_WORDS)), { maxLength: 14 }).map(w => w.join(' '))])('cleaning twice is cleaning once, and it never grows the text', text => {
    const once = cleanDictation(text)
    expect(cleanDictation(once)).toBe(once)
    expect(once.length).toBeLessThanOrEqual(text.length)
  })
})
