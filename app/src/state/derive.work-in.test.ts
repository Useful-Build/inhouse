// The new task's line under its title. Ways it could break: a long list of tools wraps over several lines; the names
// shown and the count don't add up to the tools read; the store isn't first; the list gets an Oxford comma; a short list
// is cut for nothing.
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { WORK_IN_ALL, WORK_IN_NAMED, workInLine } from './derive'

const line = (names: string[]) => { const w = workInLine(names); return w.lead + w.more + w.tail }

test.each([
  [['Shopify'], 'I can work in Shopify.'],
  [['Shopify', 'Klaviyo'], 'I can work in Shopify and Klaviyo.'],
  [['Shopify', 'Klaviyo', 'Gorgias'], 'I can work in Shopify, Klaviyo and Gorgias.'],
  [['Shopify', 'Klaviyo', 'Gorgias', 'Meta Ads'], 'I can work in Shopify, Klaviyo, Gorgias and Meta Ads.'],
  [['Shopify', 'Klaviyo', 'Gorgias', 'Meta Ads', 'Xero'], 'I can work in Shopify, Klaviyo, Gorgias and 2 more of your tools.'],
])('%j reads %j', (names, want) => {
  expect(line(names)).toBe(want)
})

test.prop([fc.uniqueArray(fc.stringMatching(/^[A-Z][a-z]{1,9}(?: [A-Z][a-z]{1,9})?$/), { minLength: 1, maxLength: 30 })], { numRuns: runs('default') })(
  'names every tool up to four, else the first three and a count of the rest, in order, on one line',
  names => {
    const w = workInLine(names)
    const text = line(names)
    expect(text).not.toMatch(/\n/)
    expect(text).not.toContain(', and ')
    expect(text.startsWith('I can work in ')).toBe(true)
    const shown = w.lead.replace(/^I can work in /, '').replace(/\.$|\sand\s$/, '').split(/, | and /)
    if (names.length <= WORK_IN_ALL) {
      expect(w.more).toBe('')
      expect(shown).toEqual(names)
    } else {
      expect(shown).toEqual(names.slice(0, WORK_IN_NAMED))
      expect(w.more).toMatch(/^\d+ more$/)
      expect(shown.length + Number.parseInt(w.more, 10)).toBe(names.length)
      expect(w.tail).toBe(' of your tools.')
    }
  },
)
