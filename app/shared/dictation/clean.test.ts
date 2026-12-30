// Ways the clean-up can go wrong, written first:
//  1. a normal word changes (a word that holds a digit word, "someone", "phone", or one digit word in prose);
//  2. a spoken id doesn't become digits, or loses the punctuation after it;
//  3. spacing changes, or the text isn't the same when cleaned twice;
//  4. hyphenated digit groups that are a date, a phone number, a range-like SKU or a longer number get joined anyway.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { cleanDictation, joinPieces, splitAfter } from './clean.ts'

describe('where a recording can be cut', () => {
  it('takes the punctuation from the answer that heard on', () => {
    expect(splitAfter('We ship today. Tell the customer.', 'we ship, today')).toEqual({ head: 'We ship today.', tail: 'Tell the customer.', sentence: true })
    expect(splitAfter('We ship today, then we call.', 'We ship today.')).toEqual({ head: 'We ship today,', tail: 'then we call.', sentence: false })
    expect(splitAfter('We ship today and I call.', 'We ship today.')).toMatchObject({ head: 'We ship today', sentence: false })
    expect(splitAfter('We ship the... no.', 'We ship the.')).toMatchObject({ sentence: false })
  })
  it.each([
    ['the words changed', 'Send the B2P program today.', 'Send the B to P.'],
    ['nothing more was said', 'We ship today.', 'We ship today.'],
    ['less was heard', 'We ship.', 'We ship today.'],
    ['nothing was heard before', 'We ship.', ''],
    ['an order number may go on', 'Refund order 104. Then call.', 'Refund order 104.'],
    ['an id word waits for its number', 'Look at order four eight two.', 'Look at order.'],
    ['a spoken number may go on', 'It has four eight in it.', 'It has four.'],
    ['a code may go on', 'How many LAMP-seven are left?', 'How many LAMP-seven?'],
    ['letters are spelled out', 'The SKU is MWB two.', 'The SKU is MWB.'],
    ['a number comes next', 'We sold 12 mugs.', 'We sold.'],
    ['a price comes next', 'Discount it by $12.50.', 'Discount it by.'],
  ])('not when %s', (_, text, said) => expect(splitAfter(text, said)).toBeNull())
})

describe('one text from the pieces', () => {
  it.each([
    [['We ship today.', 'Tell the customer.'], 'We ship today. Tell the customer.'],
    [['on fears and traumas.', 'because elections pass.'], 'on fears and traumas because elections pass.'],
    [['the most value for the...', 'business.'], 'the most value for the business.'],
    [['on fears,', 'because elections pass.'], 'on fears, because elections pass.'],
    [['Did it ship?', 'yes it did.'], 'Did it ship? yes it did.'],
    [['It shipped.', 'iPhone cases are next.'], 'It shipped. iPhone cases are next.'],
    [['', 'One.', '', 'Two.'], 'One. Two.'],
    [[], ''],
  ])('%j', (pieces, text) => expect(joinPieces(pieces)).toBe(text))
})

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
    ['order one two three oh four', 'order 12304'],
    ['Where is Order two oh nine three one right now?', 'Where is Order 20931 right now?'],
    ['order five six seven oh eight for this customer', 'order 56708 for this customer'],
    ['order five oh oh two', 'order 5002'],
    ['hash four oh two.', '#402.'],
    ['Order 30586 has a hash 204 in the note.', 'Order 30586 has a #204 in the note.'],
    ['Look at hash 204, then hash 7.', 'Look at #204, then #7.'],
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
    'order one two three oh',
    'order one two three oh, four',
    'order one two three oh twenty',
    'order oh one two three',
    'oh one two three',
    'one oh two people',
    'Oh, order that for me',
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
    'hash 12 fifty',
    'hash 204 5',
    'the hash, 204',
    'hash 204th',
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

describe('hyphenated digit groups', () => {
  it.each([
    ['Refund order 104-42, please.', 'Refund order 10442, please.'],
    ['Has order 844-75 shipped yet?', 'Has order 84475 shipped yet?'],
    ['Has order 9-1-2-3-4 shipped yet?', 'Has order 91234 shipped yet?'],
    ['order 104-42', 'order 10442'],
    ['Order 104-42.', 'Order 10442.'],
    ['Refund #104-42 please', 'Refund #10442 please'],
    ['#104-42', '#10442'],
    ['hash 104-42', '#10442'],
    ['see Hash 104-42, ok', 'see #10442, ok'],
    ['ticket 123-45', 'ticket 12345'],
    ['invoice 77-019 is late', 'invoice 77019 is late'],
    ['order number 104-42 please', 'order number 10442 please'],
    ['Order number 9-1-2-3-4.', 'Order number 91234.'],
    ['order 104-42 and order 844-75', 'order 10442 and order 84475'],
    ['order four eight two one three and order 104-42', 'order 48213 and order 10442'],
    ['order 1234-56-7', 'order 1234567'],
    ['order #104-500', 'order #104500'],
    ['order number 104-500', 'order number 104500'],
    ['hash 50-100', '#50100'],
  ])('%s -> %s', (from, to) => expect(cleanDictation(from)).toBe(to))

  it.each([
    // dates
    'order 2026-12-05',
    'order 12-05-2026',
    'order 05-12-26',
    'ticket 31-1-2025',
    'order 2026-12',
    'invoice 2025-26',
    // quantity ranges after "order" as a verb
    'Can we order 50-100 more mugs?',
    'order 100-200 units',
    'Please order 1000-1500 candles',
    // phone numbers
    'number 555-1234',
    'order number 555-1234',
    'ticket 555-123-4567',
    'order 1-555-123-4567',
    // not after an id word, or after one that is hyphenated on purpose
    'SKU 12-345',
    'sku 104-42',
    'call 104-42 now',
    'we sold 104-42 of them',
    'the number 104-42',
    'page 104-42',
    '104-42',
    // too short to be an id
    'order 1-2',
    'order 10-5',
    '#1-2',
    // letters, money, decimals, ranges with words, more hyphens than digits
    'order 104-42A',
    'order TS-204',
    'order MUG-012',
    'order $12-50',
    'order 12.5-40',
    'order 104--42',
    'order -104-42',
    'order 104- 42',
    'order 104 -42',
    'order 104-42-AB',
    'order 104-42 hundred',
    'order 104-42 twenty',
    'order 104-42 5',
    // a punctuation mark between the id word and the groups
    'order, 104-42',
    'order: 104-42',
    'order (104-42)',
    // double spaces are kept, not joined across
    'order  104-42',
  ])('leaves "%s" alone', text => expect(cleanDictation(text)).toBe(text))

  it('keeps the punctuation and the whitespace around a joined id', () => {
    expect(cleanDictation('a\torder 104-42;\nb')).toBe('a\torder 10442;\nb')
    expect(cleanDictation('order 104-42?! ok')).toBe('order 10442?! ok')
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
  test.prop([fc.constantFrom('order', 'SKU', 'ticket'), fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 3, maxLength: 10 })])('a zero said as "oh" inside an id gives the same digits as "zero"', (id, digits) => {
    const said = digits.map((d, i) => (d === 0 && i > 0 && i < digits.length - 1 ? 'oh' : DIGIT_WORDS[d])).join(' ')
    expect(cleanDictation(`${id} ${said} go`)).toBe(`${id} ${digits.join('')} go`)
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
  const groupsArb = fc.array(fc.stringMatching(/^[0-9]{1,6}$/), { minLength: 2, maxLength: 6 })
  // At least 4 digits, and not the group lengths of a date or a phone number.
  const idGroups = groupsArb.filter(g => g.join('').length >= 4).filter(g => !/^(?:4,[12],[12]|[12],[12],[24]|3,4|3,3,4|1,3,3,4)$/.test(g.map(x => x.length).join(',')))
  // Two groups that go up (a quantity range) or a year and month or fiscal year stay as written after a bare id word.
  const readsAsRange = (g: string[]) => g.length === 2 && g[1]![0] !== '0' && Number(g[1]) > Number(g[0])
  const readsAsYear = (g: string[]) => g.length === 2 && g[0]!.length === 4 && g[1]!.length === 2 && Number(g[0]) >= 1900 && Number(g[0]) <= 2099 && ((Number(g[1]) >= 1 && Number(g[1]) <= 12) || Number(g[1]) === (Number(g[0]) + 1) % 100)
  const idOnly = idGroups.filter(g => !readsAsRange(g) && !readsAsYear(g))
  test.prop([fc.constantFrom('order', 'Order', 'ticket', 'invoice', 'order number', 'ticket number'), idOnly, fc.constantFrom('', '.', ',', '?')])('hyphenated digit groups after an id word become their digits', (id, groups, trail) => {
    expect(cleanDictation(`${id} ${groups.join('-')}${trail} go`)).toBe(`${id} ${groups.join('')}${trail} go`)
  })
  // A year and month or a fiscal year (#2026-12, hash 2025-26) stays as written after "#" too, so the joined case leaves them out.
  const hashGroups = idGroups.filter(g => !readsAsYear(g))
  test.prop([hashGroups, fc.constantFrom('', '.', ',')])('a "#" token or a spoken "hash" gives #digits', (groups, trail) => {
    expect(cleanDictation(`#${groups.join('-')}${trail}`)).toBe(`#${groups.join('')}${trail}`)
    expect(cleanDictation(`hash ${groups.join('-')}${trail}`)).toBe(`#${groups.join('')}${trail}`)
  })
  test('a year and month or a fiscal year after "#" or "hash" stays as written', () => {
    for (const text of ['#2026-12', 'hash 2026-12', '#2025-26.']) expect(cleanDictation(text)).toBe(text)
  })
  test.prop([fc.constantFrom('sku', 'SKU', 'call', 'page', 'of', 'the', 'number'), idGroups])('hyphenated groups after any other word stay as written', (word, groups) => {
    const text = `${word} ${groups.join('-')} go`
    expect(cleanDictation(text)).toBe(text)
  })
  test.prop([fc.constantFrom('order', 'ticket', 'number'), fc.integer({ min: 1900, max: 2099 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 })])('a date after an id word is never joined', (id, y, m, d) => {
    for (const date of [`${y}-${m}-${d}`, `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, `${m}-${d}-${y}`, `${d}-${m}-${y}`]) {
      const text = `${id} ${date} ok`
      expect(cleanDictation(text)).toBe(text)
    }
  })
  test.prop([fc.constantFrom('order', 'ticket', 'invoice'), fc.integer({ min: 200, max: 999 }), fc.integer({ min: 200, max: 999 }), fc.integer({ min: 1000, max: 9999 })])('a phone number after an id word is never joined', (id, a, b, c) => {
    for (const phone of [`${a}-${c}`, `${a}-${b}-${c}`, `1-${a}-${b}-${c}`]) {
      const text = `${id} ${phone} ok`
      expect(cleanDictation(text)).toBe(text)
    }
  })
  test.prop([fc.array(fc.oneof(fc.constantFrom(...PROSE), fc.constantFrom(...DIGIT_WORDS), fc.stringMatching(/^#?[0-9]{1,4}(?:-[0-9]{1,4}){0,3}[.,]?$/)), { maxLength: 14 }).map(w => w.join(' '))])('cleaning twice is cleaning once, and it never grows the text', text => {
    const once = cleanDictation(text)
    expect(cleanDictation(once)).toBe(once)
    expect(once.length).toBeLessThanOrEqual(text.length)
  })
})
