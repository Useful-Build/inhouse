// The unreviewed-write card's rows (Stage 1 M4-U2b, N46). Ways it could break, written first:
//  - a line the server writes (`argumentLines`, any argument, any key, nested or not) isn't a row, or a row says a value other than
//    the one sent (a string cut, a number changed, a nested value shown as another's);
//  - one line the reader can't take whole drops or hides the others (it must hand every line back as the server wrote it);
//  - a key that holds `: `, a dot, a bracket or a quote ends its path early and splits a value in the wrong place;
//  - two names that read alike (`ticket_id`, `ticketId`) get one label, so two rows look the same;
//  - a value that carries a right-to-left override or a zero-width mark reorders or hides what it says;
//  - S-39: a joiner is escaped or dropped (the card must show what is sent), a long value isn't folded or a short one is, or
//    the joiner note is missing for a value with a joiner or shown for one without.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { argumentLines, MCP_CARD } from '../../../server/outbox/operations/mcp-tool-call'
import { CARD_ROWS } from './ask-look'
import { argRows, FOLD, folds, hasJoiners, humanize, inputsOf, isUnreviewed, shortLabels, visible } from './unreviewed'

describe('the rows of a card', () => {
  test('the mockup\'s ticket: a name in words, the value as sent', () => {
    const lines = argumentLines({ ticket_id: 4821, status: 'solved', customer_note: 'Hi Maya, your refund went out.', notify_customer: true })
    expect(argRows(lines)).toEqual([
      { label: 'Ticket id', value: '4821', rawLabel: false, rawValue: false },
      { label: 'Status', value: 'solved', rawLabel: false, rawValue: false },
      { label: 'Customer note', value: 'Hi Maya, your refund went out.', rawLabel: false, rawValue: false },
      { label: 'Notify customer', value: 'Yes', rawLabel: false, rawValue: false },
    ])
  })
  test('a nested value keeps its path exactly; an empty one says so', () => {
    const rows = argRows(argumentLines({ customer: { name: 'Maya', tags: ['a', 'b'] }, note: '', extra: {}, none: null, off: false }))
    expect(rows).toEqual([
      { label: 'customer.name', value: 'Maya', rawLabel: true, rawValue: false },
      { label: 'customer.tags[0]', value: 'a', rawLabel: true, rawValue: false },
      { label: 'customer.tags[1]', value: 'b', rawLabel: true, rawValue: false },
      { label: 'Note', value: '""', rawLabel: false, rawValue: true },
      { label: 'Extra', value: '{}', rawLabel: false, rawValue: true },
      { label: 'None', value: 'None', rawLabel: false, rawValue: false },
      { label: 'Off', value: 'No', rawLabel: false, rawValue: false },
    ])
  })
  test('a key that holds ": " or a bracket stays one path, and its value starts after it', () => {
    const rows = argRows(argumentLines({ 'a: b]': 'x: y', 'k"q': '1' }))
    expect(rows).toEqual([
      { label: '["a: b]"]', value: 'x: y', rawLabel: true, rawValue: false },
      { label: '["k\\"q"]', value: '"1"', rawLabel: true, rawValue: true },
    ])
  })
  test('names that read alike keep the words the tool wrote, so no two rows share a label', () => {
    const rows = argRows(argumentLines({ ticket_id: 1, ticketId: 2, status: 'open' }))!
    expect(rows.map(r => r.label)).toEqual(['ticket_id', 'ticketId', 'Status'])
    expect(new Set(rows.map(r => r.label)).size).toBe(3)
  })
  test('a call with no arguments, or a line that isn\'t the server\'s, gives no rows: the card shows its lines as they came', () => {
    expect(argRows(argumentLines({}))).toBeNull()
    expect(argRows([MCP_CARD.noArguments])).toBeNull()
    expect(argRows(['status: "solved"', 'Tag: VIP'])).toBeNull()
    expect(argRows(['status: solved'])).toBeNull()
    expect(argRows(['status: {"a":1}'])).toBeNull()
    expect(argRows([])).toBeNull()
  })
  test('a value with a right-to-left override or a zero-width mark is shown escaped; line breaks stay', () => {
    const rows = argRows(argumentLines({ note: 'a‮b​c\nd\u0007' }))!
    expect(rows[0]!.value).toBe('a\\u202eb\\u200bc\nd\\u0007')
    expect(visible('a‍b')).toBe('a‍b')
  })
  test('a CRLF pair is shown as sent; a lone carriage return is still escaped', () => {
    expect(visible('a\r\nb')).toBe('a\r\nb')
    expect(visible('a\rb')).toBe('a\\u000db')
    expect(visible('a\r')).toBe('a\\u000d')
    expect(visible('a\n\rb')).toBe('a\n\\u000db')
  })
  test('S-39: the two joiners are shown as sent, never escaped; the other zero-width marks still are', () => {
    const zwj = String.fromCodePoint(0x200d)
    const zwnj = String.fromCodePoint(0x200c)
    const zwsp = String.fromCodePoint(0x200b)
    expect(visible(`a${zwnj}b${zwj}c`)).toBe(`a${zwnj}b${zwj}c`)
    expect(visible(`a${zwsp}b`)).toBe('a\\u200bb')
    const rows = argRows(argumentLines({ note: `ab${zwnj}cd` }))!
    expect(rows[0]!.value).toBe(`ab${zwnj}cd`)
  })
  test('S-39: a value folds past 600 characters or 8 lines, never at or under', () => {
    expect([FOLD.chars, FOLD.lines]).toEqual([600, 8])
    expect(folds('x'.repeat(600))).toBe(false)
    expect(folds('x'.repeat(601))).toBe(true)
    expect(folds(Array.from({ length: 8 }, () => 'line').join('\n'))).toBe(false)
    expect(folds(Array.from({ length: 9 }, () => 'line').join('\n'))).toBe(true)
    expect(folds('')).toBe(false)
  })
  test('S-39: the joiner note is for a card whose lines hold a joiner, and only then', () => {
    expect(hasJoiners(argumentLines({ a: `x${String.fromCodePoint(0x200c)}y` }))).toBe(true)
    expect(hasJoiners(argumentLines({ a: { b: [`x${String.fromCodePoint(0x200d)}y`] } }))).toBe(true)
    expect(hasJoiners(argumentLines({ a: 'plain', b: 'café 日本語 🚀' }))).toBe(false)
  })
  test('a name of underscores alone has no words, so it keeps the name the tool wrote', () => {
    const rows = argRows(argumentLines({ _: 1, x: 2 }))!
    expect(rows.map(r => [r.label, r.rawLabel])).toEqual([['_', true], ['X', false]])
    expect(rows.every(r => r.label !== '')).toBe(true)
  })
  test('a string that reads like another kind of value is shown quoted, so "Yes" and true, "4821" and 4821, "None" and null never look the same', () => {
    const rows = argRows(argumentLines({ a: 'Yes', b: true, c: 'No', d: false, e: 'None', f: null, g: '4821', h: 4821, i: '[]', j: [], k: '{}', l: {}, m: '', n: 'yes' }))!
    expect(rows.map(r => [r.value, r.rawValue])).toEqual([
      ['"Yes"', true], ['Yes', false], ['"No"', true], ['No', false], ['"None"', true], ['None', false], ['"4821"', true], ['4821', false],
      ['"[]"', true], ['[]', true], ['"{}"', true], ['{}', true], ['""', true], ['yes', false],
    ])
    // Every row's value is different from the next one's: no two arguments of different kinds read alike.
    expect(new Set(rows.map(r => r.value)).size).toBe(rows.length)
  })
  test('PR 911 review round 1: a look-alike with a joiner or emoji style selector in it (allowed in values) is quoted too', () => {
    const vals = ['Yes\u200d', '\u200cNo', '4821\ufe0f', 'None\ufe0e', '[]\u200d', '\u200d']
    const rows = argRows(argumentLines(Object.fromEntries(vals.map((v, k) => [`v${k}`, v]))))!
    expect(rows.map(r => [r.value, r.rawValue])).toEqual(vals.map(v => [JSON.stringify(v), true]))
    // Next to the true, the number and the empty list it imitates, it never reads the same.
    const pair = argRows(argumentLines({ a: 'Yes\u200d', b: true, c: '4821\ufe0f', d: 4821 }))!
    expect(pair.map(r => r.value)).toEqual(['"Yes\u200d"', 'Yes', '"4821\ufe0f"', '4821'])
    // A word that only contains one is plain text.
    expect(argRows(argumentLines({ a: 'Yes\u200dsir' }))![0]).toMatchObject({ value: 'Yes\u200dsir', rawValue: false })
  })
  test('humanize', () => {
    expect(humanize('ticket_id')).toBe('Ticket id')
    expect(humanize('notifyCustomer')).toBe('Notify customer')
    expect(humanize('x-request-id')).toBe('X request id')
  })
  test('only a single card marked unreviewed is the variant', () => {
    const batch = { itemCount: 1, firstLines: [], firstRows: [], totals: { records: 1, units: 1, unitsLabel: 'calls' } }
    expect(isUnreviewed({ guardrail: 'unreviewed' })).toBe(true)
    expect(isUnreviewed({ guardrail: 'unreviewed', batch })).toBe(false)
    expect(isUnreviewed({ guardrail: 'money' })).toBe(false)
    expect(isUnreviewed({})).toBe(false)
  })
})

describe('how many inputs a card keeps in view', () => {
  const inView = (args: Record<string, unknown>) => {
    const { card, cap } = inputsOf({ guardrail: 'unreviewed' as const, lines: argumentLines(args) })
    return { shown: card.lines.slice(0, cap).map(l => l.split(':')[0]), waiting: card.lines.slice(cap).map(l => l.split(':')[0]) }
  }
  const fields = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`field_${i + 1}`, 'x']))

  test('7 inputs on a tool nobody has reviewed are all in view, what a person needs first ahead of the rest', () => {
    expect(inView({ ticket_id: 5102, status: 'solved', customer_note: 'Hi Maya', notify_customer: true, note: 'x', amount: 500, tag: 'vip' }))
      .toEqual({ shown: ['amount', 'ticket_id', 'status', 'customer_note', 'notify_customer', 'note', 'tag'], waiting: [] })
  })
  test('of 9 inputs, 8 are in view and the ninth is still on the list', () => {
    expect(inView(fields(9))).toEqual({ shown: Object.keys(fields(8)), waiting: ['field_9'] })
  })
  test('12 inputs a person needs first are all in view, past the usual 8', () => {
    const sums = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`amount_${String.fromCharCode(97 + i)}`, i + 1]))
    expect(inView({ ...fields(3), ...sums })).toEqual({ shown: Object.keys(sums), waiting: Object.keys(fields(3)) })
  })
  test('a reviewed tool\'s card, and an unreviewed one that moves real money, keep the usual rows', () => {
    const lines = argumentLines(fields(9))
    expect(inputsOf({ guardrail: 'customer', lines })).toMatchObject({ unknown: false, cap: CARD_ROWS })
    expect(inputsOf({ guardrail: 'unreviewed', movesMoney: true, lines })).toMatchObject({ unknown: false, cap: CARD_ROWS })
    expect(CARD_ROWS).toBe(2)
  })
})

const leaf = fc.oneof(fc.string(), fc.integer(), fc.double({ noNaN: true, noDefaultInfinity: true }), fc.boolean(), fc.constant(null))
const value: fc.Arbitrary<unknown> = fc.letrec(tie => ({
  v: fc.oneof({ depthSize: 'small', maxDepth: 3 }, leaf, tie('arr'), tie('obj')),
  arr: fc.array(tie('v'), { maxLength: 3 }),
  obj: fc.dictionary(fc.string({ maxLength: 8 }), tie('v'), { maxKeys: 3 }),
})).v
const args = fc.dictionary(fc.string({ minLength: 1, maxLength: 12 }), value, { minKeys: 1, maxKeys: 5 })

describe('whatever the arguments are', () => {
  /** The values a call sends, in the order the server lists them, as a row shows each. */
  const shown = (a: Record<string, unknown>): string[] => {
    const out: string[] = []
    const walk = (v: unknown) => {
      if (Array.isArray(v)) { if (v.length === 0) out.push('[]'); v.forEach(walk) }
      else if (v !== null && typeof v === 'object') { const e = Object.values(v as Record<string, unknown>); if (e.length === 0) out.push('{}'); e.forEach(walk) }
      else out.push(typeof v === 'string' ? (/^(?:Yes|No|None|\[\]|\{\}|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)?$/.test(v) ? JSON.stringify(v) : visible(v)) : v === true ? 'Yes' : v === false ? 'No' : v === null ? 'None' : String(v))
    }
    Object.values(a).forEach(walk)
    return out
  }
  test.prop([args], { numRuns: 400 })('every argument the server lists is a row, in its order, with the value it sent', a => {
    const lines = argumentLines(a)
    const rows = argRows(lines)
    expect(rows).not.toBeNull()
    expect(rows!.map(r => r.value)).toEqual(shown(a))
    // No two rows share a label, so no two look the same.
    expect(new Set(rows!.map(r => r.label)).size).toBe(rows!.length)
  })
  test.prop([fc.string()], { numRuns: 400 })('a string value comes back whole (its escapes made visible), however it is written', s => {
    const rows = argRows(argumentLines({ note: s }))!
    expect(rows).toHaveLength(1)
    expect(rows[0]!.value).toBe(/^(?:Yes|No|None|\[\]|\{\}|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)?$/.test(s) ? JSON.stringify(s) : visible(s))
  })
  test.prop([fc.array(fc.string(), { maxLength: 6 })], { numRuns: 300 })('lines that are not the server\'s never throw, and never give a row for a line that is not whole', lines => {
    const rows = argRows(lines)
    if (rows !== null) expect(rows).toHaveLength(lines.length)
  })
})

describe('shortLabels', () => {
  const rowsOf = (o: Record<string, unknown>) => argRows(argumentLines(o))!
  test('items of one list read as "Sku 1", "Sku 2"', () => {
    expect(shortLabels(rowsOf({ variants: [{ sku: 'a' }, { sku: 'b' }] }))).toEqual(['Sku 1', 'Sku 2'])
  })
  test('different fields that would read alike keep their full paths', () => {
    const rows = rowsOf({ from: { email: 'a@x.co' }, to: [{ email: 'b@x.co' }] })
    expect(shortLabels(rows)).toEqual(rows.map(r => r.label))
    const amounts = rowsOf({ transfer: { amount: 1 }, fees: [{ amount: 2 }] })
    expect(shortLabels(amounts)).toEqual(amounts.map(r => r.label))
  })
})
