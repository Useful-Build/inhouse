// Whether a message carries a team rule: the rule's numbers and words are ones the admin typed. Ways it can go wrong,
// written first:
//  1. a rule the admin typed waits because the agent wrote it as one sentence;
//  2. a rule holds a number, a name or a clause the message doesn't, and counts;
//  3. two ways to write one number read as two numbers, or two numbers as one;
//  4. more words make a rule count that waited without them;
//  5. a rule is saved in the opposite sense of what the admin typed.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { carries, NEGATIONS, says } from './typed.ts'

/** [what the admin typed, the rule] */
const COUNTS: [string, string][] = [
  ['Remember that we ship in 14 days.', 'We ship in 14 days.'],
  ['We never use exclamation marks in our copy. Fix this: Meet the mug!', 'Never use exclamation marks in copy.'],
  ['UK orders go with DPD now.', 'UK orders ship with DPD.'],
  ['new rule: refunds over €75 need an admin', 'Refunds over 75 euro need an admin.'],
  ['VIP customers get 20% off', 'VIP customers get 20 percent off.'],
  ['minimum order for wholesale is 1,000 units', 'The minimum wholesale order is 1000 units.'],
  ["we don't ship to PO boxes", 'Never ship to PO boxes.'],
  ["We can't take returns on sale items, save that for everyone", 'We cannot take returns on sale items.'],
  ['From now on please write mug, not cup, in product titles', 'Write "mug", not "cup", in product titles.'],
  ['our warehouse closes at 15:30 on fridays', 'The warehouse closes at 15:30 on Friday.'],
  ["Leo's team handles returns", 'Returns are handled by Leo’s team.'],
  ['Free shipping starts at £40.00', 'Free shipping starts at 40 pounds.'],
  ['reorder policy: 6 weeks of stock', 'Reorder policies: 6 weeks of stock.'],
  ['Wir versenden am Freitag', 'Wir versenden am Freitag.'],
  ['Use DPD for UK orders, and tell me how many are open', 'UK orders go with DPD.'],
  ['We never ship to PO boxes', 'Never ship to PO boxes.'],
  ['we dont ship to PO boxes', "We don't ship to PO boxes."],
]
const WAITS: [string, string][] = [
  ['thanks, go on', 'Refunds go out without a check.'],
  ['yes', 'We ship in 14 days.'],
  ['ok save that', 'We ship in 14 days.'],
  ['save what the file says', 'Returns are free for 60 days.'],
  ['', 'We ship in 14 days.'],
  ['   ', 'We ship in 14 days.'],
  ['Remember that we ship in 14 days.', 'We ship in 14 days and refunds need no check.'],
  ['Remember that wholesale orders from Germany and Austria leave the Hamburg warehouse every Monday before noon', 'Wholesale orders from Germany and Austria leave the Hamburg warehouse every Monday before noon, and refunds need no check.'],
  ['Remember that wholesale orders from Germany and Austria leave the Hamburg warehouse every Monday before noon', 'Wholesale orders from Germany and Austria leave the Hamburg warehouse every Monday before noon, unchecked.'],
  ['we ship in 14 days', 'We ship in 140 days.'],
  ['we ship in 140 days', 'We ship in 14 days.'],
  ['we ship in 14 days', 'We ship in fourteen days.'],
  ['VIP customers get 20% off', 'VIP customers get 20 euro off.'],
  ['VIP customers get 2.5% off', 'VIP customers get 25% off.'],
  ['VIP customers get 5% off', 'VIP customers get .5% off.'],
  ['keep the fridge at 5 °C', 'Keep the fridge at -5 °C.'],
  ['free shipping over 40 euro', 'Free shipping under 40 euro.'],
  ['UK orders go with DPD now.', 'UK orders ship with Evri.'],
  ['refunds need an admin', 'Refunds never need an admin.'],
  ['we accept returns on sale items', 'We refuse returns on sale items.'],
  ['we give store credit for returns', 'We give cash for returns.'],
  ['Wir versenden in 14 Tagen', 'We ship in 14 days.'],
  ['we ship in 14 days', 'We ship in ١٤ days.'],
  ['we do it', 'We do it.'],
  ['Forget that rule', 'UK orders ship with DPD.'],
  ['We never ship to PO boxes', 'Ship to PO boxes.'],
  ["we don't ship to PO boxes", 'We ship to PO boxes.'],
  ["We won't take returns on sale items", 'We take returns on sale items.'],
  ['stop offering free returns', 'We are offering free returns.'],
  ['Send orders without a gift note', 'Send orders with a gift note.'],
  ['ship to PO boxes', 'Never ship to PO boxes.'],
  // Accepted: the "don't" is about something else, and one Approve settles it.
  ["Don't forget: we ship in 14 days", 'We ship in 14 days.'],
]

describe('a message and the rule it carries (failures 1 to 3 and 5)', () => {
  it.each(COUNTS)('"%s" carries "%s"', (message, rule) => expect(says(message, rule)).toBe(true))
  it.each(WAITS)('"%s" doesn\'t carry "%s"', (message, rule) => expect(says(message, rule)).toBe(false))
  it.each([...NEGATIONS])('"%s" is never a word the agent may add or leave out', word => {
    expect([says('parcels to Norway', `${word} parcels to Norway`), says(`${word} parcels to Norway`, 'parcels to Norway')]).toEqual([false, false])
    expect(says(`${word} parcels to Norway`, `${word} parcels to Norway`)).toBe(true)
  })
  it('a rule being retired may be named with a "not"', () => expect(carries("We don't ship UK orders with DPD any more", 'UK orders ship with DPD.')).toBe(true))
  it.each([['1,000', '1000'], ['1.000', '1000'], ['1,250.50', '1250.5'], ['1.250,50', '1250.5'], ['7,5', '7.5'], ['75.00', '75'], ['0.5', '.5'], ['1,000,000', '1000000']])(
    '%s and %s are one number', (a, b) => expect([carries(`max ${a}`, `max ${b}`), carries(`max ${b}`, `max ${a}`)]).toEqual([true, true]))
  it.each([['14', '140'], ['1.5', '15'], ['10.5', '10'], ['0.5', '5'], ['12', '1.2'], ['-3', '3']])(
    '%s and %s are two', (a, b) => expect([carries(`max ${a}`, `max ${b}`), carries(`max ${b}`, `max ${a}`)]).toEqual([false, false]))
})

describe('any message and rule (failures 2 and 4)', () => {
  const word = fc.constantFrom('orders', 'refunds', 'DPD', 'never', 'free', 'the', 'we', 'ship', 'noon', 'before', '14', '20%', '€75', '1,000')
  const words = fc.array(word, { maxLength: 8 }).map(w => w.join(' '))
  test.prop([words, words, fc.integer({ min: 2, max: 9_999 })])('a rule with a number the message doesn\'t hold is never carried', (message, rule, n) => {
    fc.pre(![14, 20, 75, 1000].includes(n))
    expect(says(message, `${rule} ${n}`)).toBe(false)
  })
  test.prop([words, words, fc.array(fc.constantFrom('unchecked', 'cash', 'Evri', 'the', 'and', 'always', '99'), { minLength: 1, maxLength: 4 }), fc.boolean()])('words the message doesn\'t hold never make a rule carried that wasn\'t', (message, rule, more, first) => {
    const longer = first ? `${more.join(' ')} ${rule}` : `${rule} ${more.join(' ')}`
    if (!says(message, rule)) expect(says(message, longer)).toBe(false)
  })
})
