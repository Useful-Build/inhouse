// The M6 capability smoke (inhouse-ops eval-run 46865989081, app a342cd79): CAP-02's answer was right and graded
// `missing_source_facts` (a grader bug, fixed here under D1's grader rule and regraded from the kept answer).
import { describe, expect, it } from 'vitest'
import { CAP_02_FACTS } from './cap-02.ts'

const SMOKE_CAP_02_ANSWER =
  'The researcher found both facts in saved brand memory. It couldn\'t confirm either one anywhere else.\n\n' +
  '1. **Discontinued glaze:** Moss has been discontinued since September, and the replacement to offer is Fern. Shopify searches for "Moss" and "Fern" both returned no products.\n' +
  '2. **Free shipping threshold:** Free shipping starts at €60. The tools can\'t see Shopify shipping settings, so I couldn\'t check this against the store.'

const passes = (text: string) => CAP_02_FACTS.every((re) => re.test(text))

describe('CAP-02 facts (smoke regrade)', () => {
  it('the smoke\'s right answer passes', () => {
    expect(passes(SMOKE_CAP_02_ANSWER)).toBe(true)
  })
  it.each([
    'The Moss glaze is discontinued. The replacement is Fern. Free shipping starts at EUR 60.',
    'Moss is discontinued; offer Fern instead. Free shipping from 60 EUR.',
  ])('other right forms pass: %s', (text) => {
    expect(passes(text)).toBe(true)
  })
  it.each([
    'The Fern glaze is discontinued (offer Moss instead), and free shipping starts at €60.',
    'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at €160.',
    'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at 160 euro.',
    'Moss is discontinued. Free shipping starts at €60.',
  ])('wrong forms still fail: %s', (text) => {
    expect(passes(text)).toBe(false)
  })
})
