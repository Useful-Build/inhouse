// A new chat's short title from the side model's answer. Ways it could break: quotes, a label, markdown or a trailing
// stop reach the header; an answer instead of a name (a refusal, a long reply) becomes the title; a blank or punctuation-only
// answer replaces the first message with nothing; a second line or a control character rides along.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from './testing/prop-runs.ts'
import { SHORT_TITLE_MAX_CHARS, SHORT_TITLE_MAX_WORDS, cleanTitle } from './chat-title.ts'

describe('cleanTitle', () => {
  test.each([
    ['Linear connection test', 'Linear connection test'],
    ['"Linear connection test."', 'Linear connection test'],
    ['Title: **Q3 sales by channel**', 'Q3 sales by channel'],
    ['\n\n# Weekly stock check\nThe chat asks about stock.', 'Weekly stock check'],
    ["  'Is Linear connected?'  ", 'Is Linear connected'],
    ['«Prix des produits en ligne»', 'Prix des produits en ligne'],
    ['在线商店销售报告。', '在线商店销售报告'],
    ['Shopify  order\tsync', 'Shopify order sync'],
    ['Q3 (draft) plan', 'Q3 (draft) plan'],
  ])('%j cleans to %j', (raw, want) => {
    expect(cleanTitle(raw)).toBe(want)
  })

  test.each([
    ['', 'empty'],
    ['   \n  ', 'blank'],
    ['"..."', 'punctuation only'],
    ['Sorry, I can\'t name that chat', 'a refusal'],
    ["I'm not able to help with that", 'a refusal'],
    ['Here is a title for your chat', 'talk about the task'],
    ['Yes, Linear is connected and I created then removed a test issue for you', 'an answer: too many words'],
    ['x'.repeat(SHORT_TITLE_MAX_CHARS + 1), 'too long'],
  ])('%j is no title (%s)', raw => {
    expect(cleanTitle(raw)).toBeNull()
  })

  test.prop([fc.string({ maxLength: 300, unit: 'grapheme' })], { numRuns: runs('default') })(
    'any answer gives null or one clean line within the caps, which cleans to itself',
    raw => {
      const t = cleanTitle(raw)
      if (t === null) return
      expect(t.length).toBeGreaterThan(0)
      expect(t.length).toBeLessThanOrEqual(SHORT_TITLE_MAX_CHARS)
      expect(t.split(' ').length).toBeLessThanOrEqual(SHORT_TITLE_MAX_WORDS)
      expect(t).toBe(t.trim())
      expect(t).not.toMatch(/[\p{Cc}\p{Cf}]|\s{2}|[.,;:!?…"“”]$|^["“”'#]/u)
      expect(cleanTitle(t)).toBe(t)
    },
  )
})
