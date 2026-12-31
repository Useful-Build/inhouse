// A new chat's short title from the side model's answer. Ways it could break: quotes, a label, markdown or a trailing
// stop or wrapping tags reach the header; an answer instead of a name (a refusal, a long reply) becomes the title; a blank or punctuation-only
// answer replaces the first message with nothing; a second line or a control character rides along; an older name shows
// the tags it was saved in, or a name that only mentions a tag loses it.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from './testing/prop-runs.ts'
import { SHORT_TITLE_MAX_CHARS, SHORT_TITLE_MAX_WORDS, capitalFirst, cleanTitle, shownTitle } from './chat-title.ts'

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
    ['weekly stock check', 'Weekly stock check'],
    ['eBay listing fixes', 'eBay listing fixes'],
    ['<title>Library Image Background Removal QA</title>', 'Library Image Background Removal QA'],
    ['<title>\nWeekly stock check\n</title>', 'Weekly stock check'],
    ['**Title:** <name>"Weekly stock check."</name>.', 'Weekly stock check'],
    ['Margin < 20% products', 'Margin < 20% products'],
    ['Fix the <title> tag', 'Fix the <title> tag'],
    ['<h1> and </h1> usage', '<h1> and </h1> usage'],
    ['<b>Old</b> vs <b>new</b>', '<b>Old</b> vs <b>new</b>'],
  ])('%j cleans to %j', (raw, want) => {
    expect(cleanTitle(raw)).toBe(want)
  })

  test.each([
    ['', 'empty'],
    ['   \n  ', 'blank'],
    ['"..."', 'punctuation only'],
    ['<title></title>', 'empty tags'],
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

// A title starts with a capital. Ways it could break: a brand's own casing is undone (IPhone, EBay), more than the first
// letter changes, a title grows past its cap, or a second pass changes it again.
describe('capitalFirst', () => {
  test.each([
    ['what sold best?', 'What sold best?'],
    ['élan stock', 'Élan stock'],
    ['x', 'X'],
    ['e-commerce returns', 'E-commerce returns'],
    ['iPhone cases', 'iPhone cases'],
    ['eBay listings', 'eBay listings'],
    ['macOS app sales', 'macOS app sales'],
    ['Already fine', 'Already fine'],
    ['3 day stock check', '3 day stock check'],
    ['"quoted" words', '"quoted" words'],
    ['ßtraße', 'ßtraße'],
    ['', ''],
  ])('%j starts as %j', (title, want) => {
    expect(capitalFirst(title)).toBe(want)
  })

  test.prop([fc.string({ maxLength: 80, unit: 'grapheme' })], { numRuns: runs('default') })(
    'only a lower-case first letter of a word without capitals changes, the length stays and a second pass changes nothing',
    title => {
      const t = capitalFirst(title)
      const [was = '', ...rest] = title
      const [now = ''] = t
      expect(t.length).toBe(title.length)
      expect(t).toBe(now + rest.join(''))
      expect(capitalFirst(t)).toBe(t)
      const first = title.split(/\s/u)[0]!
      const wanted = /^\p{Ll}/u.test(was) && !/\p{Lu}/u.test(first) && was.toUpperCase().length === was.length
      expect(now).toBe(wanted ? was.toUpperCase() : was)
    },
  )
})

test.each([
  ['<title>Library Image Background Removal QA</title>', 'Library Image Background Removal QA'],
  ['<title>\nweekly stock check\n</title>', 'weekly stock check'],
  ['Weekly stock check', 'Weekly stock check'],
  ['Fix the <title> tag', 'Fix the <title> tag'],
  ['<title> is missing on our product pages', '<title> is missing on our product pages'],
  ['<title>Old</title> or <title>New</title>', '<title>Old</title> or <title>New</title>'],
  ['<h1>Sale</h1>', '<h1>Sale</h1>'],
  ['<title> </title>', '<title> </title>'],
])('a stored name %j shows as %j', (stored, shown) => {
  expect(shownTitle(stored)).toBe(shown)
})
