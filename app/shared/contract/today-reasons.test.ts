// The reasons a card isn't a problem, and what a rule made from one says. Ways it can fail, written first:
//  1. a kind has no reasons, not three, or two that read the same, or words the rule's door refuses;
//  2. two rules read the same, or a person's own words read as ours;
//  3. a red record a rule left out isn't in the line, isn't called urgent, or comes after the others;
//  4. pasted words keep a character that doesn't show, so the door refuses what the person was shown.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { runs } from '../testing/prop-runs.ts'
import { AddCheckRuleSchema, RuleWordsSchema } from './check-rules.ts'
import { KIND_KEYS, SEVERITIES } from './today-kinds.ts'
import { KIND_REASONS, RULE_WORDS_MAX, leftOutLine, plainLine, ruleSentence } from './today-reasons.ts'

const RED = SEVERITIES[1]

describe('the reasons', () => {
  it.each(KIND_KEYS)('%s has three, each a rule its door takes (failure 1)', kind => {
    const { reasons, bySku } = KIND_REASONS[kind]
    expect(reasons).toHaveLength(3)
    expect(new Set(reasons.map(r => r.label)).size).toBe(3)
    expect(new Set(reasons.map(r => r.words)).size).toBe(3)
    for (const r of reasons) expect(AddCheckRuleSchema.safeParse({ kind, words: r.words, skus: bySku ? ['MUG-01'] : [] }).success).toBe(true)
  })

  it('a rule for a product kind names its SKUs, and only one for a product kind does', () => {
    expect(AddCheckRuleSchema.safeParse({ kind: 'low-stock', words: 'seasonal products', skus: [] }).success).toBe(false)
    expect(AddCheckRuleSchema.safeParse({ kind: 'late-orders', words: 'preorders', skus: ['MUG-01'] }).success).toBe(false)
  })
})

describe('the sentence a person confirms (failure 2)', () => {
  it('reads on from a fixed reason, quotes a person\'s own words, and names every SKU', () => {
    expect(ruleSentence({ kind: 'late-orders', words: 'preorders', skus: [] })).toBe('Ignore preorders in late orders')
    expect(ruleSentence({ kind: 'late-orders', words: 'the customer is a friend', skus: [] })).toBe('Ignore late orders like this: “the customer is a friend”')
    expect(ruleSentence({ kind: 'low-stock', words: "products we won't reorder", skus: ['MUG-01', 'CAP-02'] })).toBe("Ignore MUG-01 and CAP-02 in low stock: products we won't reorder")
    expect(ruleSentence({ kind: 'low-stock', words: 'last batch', skus: ['MUG-01'] })).toBe('Ignore MUG-01 in low stock: “last batch”')
  })
  it('is another one for every kind and reason', () => {
    const all = KIND_KEYS.flatMap(kind => KIND_REASONS[kind].reasons.map(r => ruleSentence({ kind, words: r.words, skus: KIND_REASONS[kind].bySku ? ['MUG-01'] : [] })))
    expect(new Set(all).size).toBe(all.length)
  })
})

describe('the line for what the rules left out (failure 3)', () => {
  it('says nothing for nothing, counts in words, and names one rule or more', () => {
    expect(leftOutLine([])).toBeNull()
    expect(leftOutLine([{ rule: 'cr_a', kind: 'late-orders', count: 2, sev: '#b97a14' }])).toEqual({ text: 'Left out by your rule: 2 late orders', urgent: false })
    expect(leftOutLine([
      { rule: 'cr_a', kind: 'late-orders', count: 1, sev: '#b97a14' }, { rule: 'cr_b', kind: 'late-orders', count: 1, sev: '#b97a14' }, { rule: 'cr_c', kind: 'dispute-deadline', count: 1, sev: RED },
    ])).toEqual({ text: 'Left out by your rules: 1 urgent dispute and 2 late orders', urgent: true })
  })

  const entry = fc.record({ rule: fc.constantFrom('cr_a', 'cr_b', 'cr_c'), kind: fc.constantFrom(...KIND_KEYS), count: fc.integer({ min: 1, max: 500 }), sev: fc.constantFrom(...SEVERITIES) })
  test.prop([fc.array(entry, { minLength: 1, maxLength: 12 })], { numRuns: runs('default') })('every red record is in it, called urgent and ahead of the rest', all => {
    const line = leftOutLine(all)!
    const red = all.filter(l => l.sev === RED)
    expect(line.urgent).toBe(red.length > 0)
    for (const kind of new Set(red.map(l => l.kind))) {
      const count = red.filter(l => l.kind === kind).reduce((n, l) => n + l.count, 0)
      expect(line.text).toContain(`${count} urgent ${KIND_REASONS[kind].record[count === 1 ? 0 : 1]}`)
    }
    // No urgent part follows one that isn't.
    const parts = line.text.replace(/^Left out by your rules?: /, '').split(/, | and (?=\d)/)
    expect(parts.map(p => p.includes(' urgent ')).lastIndexOf(true)).toBe(new Set(red.map(l => l.kind)).size - 1)
  })
})

describe('typed words', () => {
  test.prop([fc.string({ unit: 'binary', maxLength: 200 })], { numRuns: runs('default') })('are kept as one line the door takes, or as nothing (failure 4)', typed => {
    const words = plainLine(typed).slice(0, RULE_WORDS_MAX).trim()
    // A cut through a pair of code units leaves half a character, which the door refuses and the field's own limit can't make.
    fc.pre(!/[\uD800-\uDFFF]/u.test(words))
    expect(words === '' || RuleWordsSchema.safeParse(words).success).toBe(true)
    if (words !== '') expect(RuleWordsSchema.parse(words)).toBe(words)
  })
})
