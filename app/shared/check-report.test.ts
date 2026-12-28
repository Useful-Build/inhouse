// A store check run's report in fixed words. Ways it can fail, written first:
//  1. a card's own words (a model wrote them) draw as markdown: a link, bold, a heading, a table, a new list item or
//     a new line that reads as the report's own;
//  2. the first line counts wrong, lists tools oddly ("A, B, and C"), or claims a clear day beside something unread;
//  3. a run that saved nothing, or is still going, reads as a result.
import { fc, test as fcTest } from '@fast-check/vitest'
import { describe, expect, test } from 'vitest'
import { runs } from './testing/prop-runs.ts'
import { checkReport, plainWords } from './check-report.ts'

const card = (title: string, sub = 'A detail.', next = 'Do the next thing') => ({ title, sub, next })
const result = (over: Partial<Extract<Parameters<typeof checkReport>[0], { state: 'result' }>> = {}) => checkReport({ state: 'result', cards: [], checked: ['Shopify'], unread: [], ...over })

describe('plainWords (failure 1)', () => {
  test.each([
    ['Order #4821 is stuck for 4 days', 'Order #4821 is stuck for 4 days'],
    ['Amazon paid out $1,240 less', 'Amazon paid out $1,240 less'],
    ['**bold** and _it_ and `code`', '\\*\\*bold\\*\\* and \\_it\\_ and \\`code\\`'],
    ['[click](https://evil.example)', '\\[click\\](https://evil.example)'],
    ['<img src=x> a | b ~~c~~', '\\<img src=x\\> a \\| b \\~\\~c\\~\\~'],
    ['# A heading', '\\# A heading'],
    ['- a list', '\\- a list'],
    ['1. a list', '1\\. a list'],
    ['--- a rule', '\\--- a rule'],
    ['===', '\\==='],
    ['two\nlines\n\nand more', 'two lines and more'],
    ['$$x$$ &amp; AT&T', '\\$\\$x\\$\\$ \\&amp; AT&T'],
    ['back\\slash', 'back\\\\slash'],
  ])('%j', (raw, plain) => { expect(plainWords(raw)).toBe(plain) })

  fcTest.prop([fc.string({ maxLength: 200, unit: 'grapheme' })], { numRuns: runs('default'), examples: [['0)']] })(
    'is one line, with every markdown mark escaped and no block start',
    raw => {
      const out = plainWords(raw)
      expect(out).not.toMatch(/[\n\r]/)
      // Without its escaped pairs, no mark is left that could start markdown.
      const bare = out.replace(/\\[\\`*_[\]<>|~$&#+=.)-]/g, '')
      expect(bare).not.toMatch(/[\\`*_[\]<>|~]/)
      expect(bare).not.toMatch(/\$\$/)
      expect(out).not.toMatch(/^(#{1,6}( |$)|[-+=]|\d+[.)])/)
    },
  )

  fcTest.prop([fc.array(fc.record({ title: fc.string({ maxLength: 120 }), sub: fc.string({ maxLength: 200 }), next: fc.string({ minLength: 1, maxLength: 140 }) }), { maxLength: 15 })], { numRuns: runs('default') })(
    "a card's words never add a line or a list item to the report",
    cards => {
      const lines = result({ cards }).split('\n')
      expect(lines.filter(l => l.startsWith('- '))).toHaveLength(cards.length)
      expect(lines.filter(l => l.startsWith('  Next: '))).toHaveLength(cards.length)
      // The first line, a blank, then two or three lines a card.
      expect(lines).toHaveLength(cards.length === 0 ? 1 : 2 + cards.reduce((n, c) => n + (c.sub.trim() === '' ? 2 : 3), 0))
    },
  )
})

describe('a run with a result (failure 2)', () => {
  test('counts its cards and lists what it checked without an Oxford comma', () => {
    expect(result({ cards: [card('One')] }).split('\n')[0]).toBe('I checked Shopify and found 1 thing for Today.')
    expect(result({ cards: [card('One'), card('Two')], checked: ['Shopify', 'Stripe'] }).split('\n')[0]).toBe('I checked Shopify and Stripe and found 2 things for Today.')
    expect(result({ cards: [card('One')], checked: ['Shopify', 'Stripe', 'Klaviyo'] }).split('\n')[0]).toBe('I checked Shopify, Stripe and Klaviyo and found 1 thing for Today.')
    expect(result({ cards: [card('One')], checked: [] }).split('\n')[0]).toBe('I found 1 thing for Today.')
  })

  test('a clear day is all clear only when everything was read', () => {
    expect(result()).toBe('I checked Shopify. Nothing needs you today.')
    expect(result({ checked: [] })).toBe('Nothing needs you today.')
    expect(result({ unread: ['refunds'], skipped: [{ name: 'Stripe', note: 'Paused in Connectors' }, { name: 'Klaviyo', note: null }] })).toBe([
      'I checked Shopify. Nothing I read needs you today.', '', "I couldn't read:", '- Refunds', '- Stripe: paused in Connectors', '- Klaviyo', '', 'Cards an earlier check found there stay on Today.',
    ].join('\n'))
  })

  test('never says nothing needs you beside what a rule left out', () => {
    const leftOut = 'Left out by your rule: 1 urgent dispute'
    expect(result({ leftOut })).toBe(`I checked Shopify and found nothing outside your rules.\n\n${leftOut}.`)
    expect(result({ leftOut, unread: ['refunds'] }).split('\n')[0]).toBe('I checked Shopify and found nothing outside your rules in what I read.')
    expect(result({ leftOut, cards: [card('One')] }).split('\n')[0]).toBe('I checked Shopify and found 1 thing for Today.')
  })

  test('says when it found more than Today shows, what is worth a look, and when a newer check took its place', () => {
    const text = result({ cards: [card('One'), card('Two')], tooMany: true, leads: [{ question: 'Which products will sell out in the next 14 days?', fact: 'Canvas Day Pack has 9 days of stock left.' }], overtaken: true })
    // Nothing of an overtaken run reached Today, so its first line never says Today shows or holds its cards.
    expect(text.split('\n')[0]).toBe('I checked Shopify and found more than 2 things. Here are 2.')
    expect(result({ cards: [card('One'), card('Two')], tooMany: true }).split('\n')[0]).toBe('I checked Shopify and found more than 2 things. Today shows these 2.')
    expect(result({ cards: [card('One')], overtaken: true }).split('\n')[0]).toBe('I checked Shopify and found 1 thing.')
    expect(text).toContain('\n\nWorth a look:\n- Which products will sell out in the next 14 days? Canvas Day Pack has 9 days of stock left.')
    expect(text.endsWith("A newer check finished before this one, so Today shows that check's cards.")).toBe(true)
  })

  test('counts the kinds found past the cap with its cards, says Today shows the most urgent, and lists the rest by name', () => {
    const text = result({ cards: [card('One'), card('Two')], more: ['Low stock', 'Open returns'] })
    expect(text.split('\n\n')[0]).toBe('I checked Shopify and found 4 things. Today shows the 2 most urgent.')
    expect(text).toContain('\n\nAlso found, without a card from this check:\n- Low stock\n- Open returns')
    expect(result({ cards: [card('One')], more: ['Low stock'], overtaken: true }).split('\n')[0]).toBe('I checked Shopify and found 2 things. Here is the most urgent one.')
    // Every card dropped as unread, the rest still named: no "0 most urgent".
    expect(result({ cards: [], more: ['Low stock'] }).split('\n\n')).toEqual(['I checked Shopify and found 1 thing.', 'Also found, without a card from this check:\n- Low stock'])
    expect(result({ cards: [card('One')], more: [] }).split('\n')[0]).toBe('I checked Shopify and found 1 thing for Today.')
  })

  test('a card whose title is only spaces keeps its place and its other lines, and never writes bold around nothing', () => {
    const text = result({ cards: [card('   ', 'A detail.'), card(' \t', '')] })
    expect(text).not.toContain('****')
    expect(text.split('\n').slice(2)).toEqual(['- ', '  A detail.', '  Next: Do the next thing', '- ', '  Next: Do the next thing'])
  })

  test('names the tools switched off for the check, as off and never as unread', () => {
    const one = result({ cards: [], off: ['Stripe'] })
    expect(one).toBe('I checked Shopify. Nothing needs you today.\n\nStripe is switched off for this check.')
    expect(result({ cards: [card('One')], off: ['Stripe', 'Klaviyo'], unread: ['refunds'] }).split('\n\n').slice(2)).toEqual([
      "I couldn't read:\n- Refunds", 'Cards an earlier check found there stay on Today.', 'Stripe and Klaviyo are switched off for this check.',
    ])
  })

  test("an older run, whose cards weren't kept with it, says how many it found and why they aren't listed", () => {
    expect(result({ cards: null, found: 3 })).toBe("I checked Shopify and found 3 things for Today.\n\nThis check ran before reports listed each card, so they aren't listed here.")
    expect(result({ cards: null, found: 0 })).toBe('I checked Shopify. Nothing needs you today.')
    expect(result({ cards: null, found: null })).toBe('I checked Shopify.')
  })
})

describe('a run with no result (failure 3)', () => {
  test('each cause in its own fixed words', () => {
    expect(checkReport({ state: 'running' })).toBe('This check is still running. Its report shows here when it finishes.')
    expect(checkReport({ state: 'stopped', why: 'not_connected' })).toBe("Shopify isn't connected, so there was nothing to check.")
    expect(checkReport({ state: 'stopped', why: 'didnt_finish', reading: 'returns' })).toBe('This check stopped before it finished, so nothing from it was saved.\n\nIt stopped while reading returns.\n\nCards from earlier checks stay on Today.')
    expect(checkReport({ state: 'stopped', why: 'didnt_finish' })).toBe('This check stopped before it finished, so nothing from it was saved.\n\nCards from earlier checks stay on Today.')
    expect(checkReport({ state: 'stopped', why: 'model_unavailable' }))
      .toBe("The model service wasn't available. This check stopped before it finished, so nothing from it was saved.\n\nRun the check again.\n\nCards from earlier checks stay on Today.")
    expect(checkReport({ state: 'stopped', why: 'invalid' })).toBe("This check finished, but its result couldn't be used, so nothing from it was saved.\n\nCards from earlier checks stay on Today.")
  })
})
